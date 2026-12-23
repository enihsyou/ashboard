"""Append completed minutes and their corrections. The cache and the permanent log have separate lifetimes."""

import logging
import os
from datetime import date, datetime, time
from pathlib import Path
from threading import Lock
from typing import Self

from pydantic import MISSING, BaseModel, ValidationError, model_validator

from ashboard.calendar import CALENDARS, MAINLAND, SHANGHAI
from ashboard.constants import HISTORY_OPEN_DAYS
from ashboard.instruments import DOMESTIC_INDEXES, HK_INDEX, INDEXES, price_change
from ashboard.models import (
    BreadthPoint,
    Feed,
    FlowPoint,
    FlowValues,
    Funding,
    MarketSnapshot,
    MarketUpdate,
    PricePoint,
    Quote,
    TurnoverPoint,
)
from ashboard.series import merge_minutes, prefer_present

HISTORY_DIR = Path(
    os.environ.get(
        "ASHBOARD_HISTORY_DIR", Path.home() / ".local/share/ashboard/history"
    )
)
log = logging.getLogger(__name__)


class Minutes(BaseModel):
    funding: list[FlowPoint] = []
    momentum: dict[str, dict[str, float]] = {}
    overseas: dict[str, Quote] = {}
    trends: dict[str, list[PricePoint]] = {}
    # These three fields are only written in the disposable cache.
    prices: dict[str, list[PricePoint]] = {}
    breadth: list[BreadthPoint] = []
    turnover: list[TurnoverPoint] = []

    @model_validator(mode="after")
    def validate_times(self) -> Self:
        # An invalid time in a damaged file must not break startup or review.
        for symbol in self.overseas.keys() | self.trends.keys():
            if symbol not in INDEXES:
                raise ValueError(f"Unknown index {symbol}")
        for points in [
            self.funding,
            self.breadth,
            self.turnover,
            *self.prices.values(),
            *self.trends.values(),
            *(q.points for q in self.overseas.values()),
        ]:
            for point in points:
                time.fromisoformat(point.time)
        return self

    def extend(self, batch: "Minutes") -> None:
        if batch.funding:
            self.funding = merge_minutes(self.funding, batch.funding)
        if batch.breadth:
            self.breadth = merge_minutes(self.breadth, batch.breadth)
        if batch.turnover:
            self.turnover = merge_minutes(self.turnover, batch.turnover)
        for symbol, values in batch.momentum.items():
            self.momentum.setdefault(symbol, {}).update(values)
        for symbol, points in batch.prices.items():
            self.prices[symbol] = merge_minutes(self.prices.get(symbol, []), points)
        self.overseas.update(batch.overseas)
        for symbol, more in batch.trends.items():
            if symbol in self.overseas:
                quote = self.overseas[symbol]
                quote.points = merge_minutes(quote.points, more)
            else:
                log.warning(
                    "History missing base quote for %s, ignored %d minutes",
                    symbol,
                    len(more),
                )

    @classmethod
    def read(cls, path: Path) -> "Minutes":
        data = cls()
        try:
            with path.open("rb") as file:
                for number, line in enumerate(file, 1):
                    try:
                        data.extend(cls.model_validate_json(line))
                    except ValidationError as error:
                        log.warning(
                            "Invalid history %s line %d: %s", path, number, error
                        )
        except FileNotFoundError:
            return data
        except OSError:
            log.warning("Cannot read %s", path, exc_info=True)
        return data

    def restore(self, snapshot: MarketSnapshot) -> None:
        day = snapshot.trade_date
        if not day:
            return
        if self.funding:
            points = merge_minutes(self.funding, snapshot.funding.points)
            last = points[-1]
            snapshot.funding = Funding(
                points=points,
                source="东方财富",
                feed=Feed(
                    status="closed",
                    as_of=datetime.combine(
                        day, time.fromisoformat(last.time), SHANGHAI
                    ),
                ),
                current=FlowValues(**last.model_dump()),
            )
        snapshot.breadth.points = merge_minutes(self.breadth, snapshot.breadth.points)
        snapshot.turnover.points = merge_minutes(
            self.turnover, snapshot.turnover.points
        )
        for q in snapshot.indexes:
            if q.chart_feed and q.chart_feed.as_of and q.chart_feed.as_of.date() != day:
                continue
            q.points = merge_minutes(self.prices.get(q.symbol, []), q.points)
            values = self.momentum.get(q.symbol, {})
            for p in q.points:
                if p.momentum is None and p.time in values:
                    p.momentum = values[p.time]
        for symbol, quote in self.overseas.items():
            if not quote.points:
                continue
            target = snapshot.indexes if symbol == HK_INDEX.symbol else snapshot.apac
            cached = next((q for q in target if q.symbol == symbol), None)
            if cached and cached.feed.as_of and cached.feed.as_of.date() != day:
                continue
            points = merge_minutes(quote.points, cached.points if cached else [])
            last = points[-1]
            stamp = datetime.combine(day, time.fromisoformat(last.time), SHANGHAI)
            if cached and cached.feed.as_of and cached.feed.as_of >= stamp:
                cached.points = points
                continue
            quote.points = points
            quote.feed = Feed(status="closed", as_of=stamp)
            quote.price = last.price
            if quote.previous_close:
                quote.change, quote.change_pct = price_change(
                    last.price, quote.previous_close, INDEXES[symbol].kind
                )
            if cached:
                target[target.index(cached)] = quote
            else:
                target.append(quote)


class MinuteLog:
    def __init__(self, path: Path):
        self.path = path
        self.size = -1
        self.saved = Minutes()

    def refresh(self) -> None:
        size = self.path.stat().st_size if self.path.exists() else 0
        if size != self.size:
            self.saved = Minutes.read(self.path)
            self.size = size

    def append(self, batch: Minutes) -> None:
        if not any(value for _, value in batch):
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.path.open("a+b") as file:
            # Keep a truncated final line from swallowing the next valid batch.
            if file.tell():
                file.seek(-1, 2)
                if file.read(1) != b"\n":
                    file.write(b"\n")
            file.write(batch.model_dump_json(exclude_defaults=True).encode() + b"\n")
            self.size = file.tell()
        # Keep a stable comparison baseline even if the collector revises its points.
        self.saved.extend(batch.model_copy(deep=True))


def fresh[T: (PricePoint, FlowPoint, BreadthPoint, TurnoverPoint)](
    points: list[T], saved: list[T], final: bool
) -> list[T]:
    known = {p.time: p for p in saved}
    changes = []
    for point in points if final else points[:-1]:
        old = known.get(point.time)
        if old is None:
            changes.append(point)
        elif point != old and (revised := prefer_present(old, point)) != old:
            changes.append(revised)
    return changes


class HistoryArchive:
    def __init__(self, directory: Path):
        self.directory = directory
        self.logs: dict[date, MinuteLog] = {}
        self.lock = Lock()

    def record_update(self, update: MarketUpdate, now: datetime) -> None:
        # A different feed's refresh must never finalize an old cached tail.
        data = MarketSnapshot(source="eltdx", generated_at=now)
        data.indexes = update.index_charts
        if update.hong_kong is not MISSING:
            data.indexes = [*data.indexes, update.hong_kong]
        if update.apac is not MISSING:
            data.apac = update.apac
        if update.funding is not MISSING:
            data.funding = update.funding
        self.record(data, now)

    def record(self, snapshot: MarketSnapshot, now: datetime) -> None:
        days = {
            q.feed.as_of.date()
            for q in [*snapshot.indexes, *snapshot.apac]
            if q.feed.as_of and q.points and q.symbol not in DOMESTIC_INDEXES
        }
        for quote in snapshot.indexes:
            if quote.chart_feed and quote.chart_feed.as_of and quote.points:
                days.add(quote.chart_feed.as_of.date())
        if snapshot.funding.feed.as_of and snapshot.funding.points:
            days.add(snapshot.funding.feed.as_of.date())
        with self.lock:
            for day in days:
                if day > now.date():
                    continue
                try:
                    self._record_day(snapshot, day, now)
                except OSError:
                    log.warning("Cannot append history for %s", day, exc_info=True)
            for day in sorted(self.logs)[:-HISTORY_OPEN_DAYS]:
                del self.logs[day]

    def _record_day(self, snapshot: MarketSnapshot, day: date, now: datetime) -> None:
        if day not in self.logs:
            self.logs[day] = MinuteLog(self.directory / f"{day}.jsonl")
        journal = self.logs[day]
        journal.refresh()
        saved = journal.saved
        batch = Minutes()
        funding = snapshot.funding
        if funding.points and funding.feed.as_of and funding.feed.as_of.date() == day:
            batch.funding = fresh(
                funding.points,
                saved.funding,
                MAINLAND.settled(day, now, funding.points[-1].time),
            )
        for q in [*snapshot.indexes, *snapshot.apac]:
            if not q.points:
                continue
            symbol = q.symbol
            if symbol in DOMESTIC_INDEXES:
                if (
                    not q.chart_feed
                    or not q.chart_feed.as_of
                    or q.chart_feed.as_of.date() != day
                ):
                    continue
                values = saved.momentum.get(symbol, {})
                points = (
                    q.points
                    if MAINLAND.settled(day, now, q.points[-1].time)
                    else q.points[:-1]
                )
                delta = {
                    p.time: p.momentum
                    for p in points
                    if p.momentum is not None and p.momentum != values.get(p.time)
                }
                if delta:
                    batch.momentum[symbol] = delta
            elif q.feed.as_of and q.feed.as_of.date() == day:
                market = CALENDARS[INDEXES[symbol].session_key]
                old = saved.overseas.get(symbol)
                new = fresh(
                    q.points,
                    old.points if old else [],
                    market.settled(day, now, q.points[-1].time),
                )
                if new:
                    if old:
                        batch.trends[symbol] = new
                    else:
                        # Store the instrument metadata once, without the live tick.
                        batch.overseas[symbol] = Quote(
                            symbol=symbol,
                            name=q.name,
                            market=q.market,
                            currency=q.currency,
                            previous_close=q.previous_close,
                            sessions=q.sessions,
                            chart_state="ready",
                            points=new,
                        )
        journal.append(batch)


def cached_summary(snapshot: MarketSnapshot, journal: MinuteLog) -> MarketSnapshot:
    journal.refresh()
    saved = journal.saved
    batch = Minutes()
    indexes = []
    for q in snapshot.indexes:
        if (
            q.symbol in DOMESTIC_INDEXES
            and q.points
            and q.chart_feed
            and q.chart_feed.as_of
            and q.chart_feed.as_of.date() == snapshot.trade_date
        ):
            # Momentum lives in the permanent archive, not in this price journal.
            prices = [
                p.model_copy(update={"momentum": None}) if p.momentum is not None else p
                for p in q.points[:-1]
            ]
            new = fresh(prices, saved.prices.get(q.symbol, []), True)
            if new:
                batch.prices[q.symbol] = new
        indexes.append(q.model_copy(update={"points": q.points[-1:]}))
    batch.breadth = fresh(snapshot.breadth.points, saved.breadth, False)
    batch.turnover = fresh(snapshot.turnover.points, saved.turnover, False)
    journal.append(batch)
    return snapshot.model_copy(
        update={
            "indexes": indexes,
            "apac": [
                q.model_copy(update={"points": q.points[-1:]}) for q in snapshot.apac
            ],
            "funding": snapshot.funding.model_copy(
                update={"points": snapshot.funding.points[-1:]}
            ),
            "breadth": snapshot.breadth.model_copy(
                update={"points": snapshot.breadth.points[-1:]}
            ),
            "turnover": snapshot.turnover.model_copy(
                update={"points": snapshot.turnover.points[-1:]}
            ),
        }
    )
