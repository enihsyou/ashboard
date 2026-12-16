"""Append completed minutes once. The cache and the permanent log have separate lifetimes."""

import logging
import os
from datetime import date, datetime, time, timedelta
from pathlib import Path
from threading import Lock
from typing import Self

from pydantic import MISSING, BaseModel, ValidationError, model_validator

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
from ashboard.schedule import MAINLAND, SESSIONS, SHANGHAI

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
        for point in self.funding:
            time.fromisoformat(point.time)
        for points in [
            *self.trends.values(),
            *(q.points for q in self.overseas.values()),
        ]:
            for point in points:
                time.fromisoformat(point.time)
        return self

    def extend(self, batch: "Minutes") -> None:
        self.funding.extend(batch.funding)
        self.breadth.extend(batch.breadth)
        self.turnover.extend(batch.turnover)
        for symbol, values in batch.momentum.items():
            self.momentum.setdefault(symbol, {}).update(values)
        for symbol, points in batch.prices.items():
            self.prices.setdefault(symbol, []).extend(points)
        self.overseas.update(batch.overseas)
        for symbol, more in batch.trends.items():
            if symbol in self.overseas:
                self.overseas[symbol].points.extend(more)

    @classmethod
    def read(cls, path: Path) -> "Minutes":
        data = cls()
        try:
            with path.open("rb") as file:
                for line in file:
                    try:
                        data.extend(cls.model_validate_json(line))
                    except ValidationError:
                        continue
        except FileNotFoundError:
            pass
        except OSError:
            log.warning("Cannot read %s", path, exc_info=True)
        return data

    def restore(self, snapshot: MarketSnapshot) -> None:
        day = snapshot.trade_date
        if not day:
            return
        if self.funding:
            points = joined(self.funding, snapshot.funding.points)
            last = points[-1]
            snapshot.funding = Funding(
                points=points,
                source="东方财富",
                feed=Feed(
                    status="closed",
                    as_of=datetime.fromisoformat(f"{day}T{last.time}+08:00"),
                ),
                current=FlowValues(**last.model_dump()),
            )
        snapshot.breadth.points = joined(self.breadth, snapshot.breadth.points)
        snapshot.turnover.points = joined(self.turnover, snapshot.turnover.points)
        for q in snapshot.indexes:
            if (
                q.chart_feed
                and q.chart_feed.as_of
                and q.chart_feed.as_of.date().isoformat() != day
            ):
                continue
            q.points = joined(self.prices.get(q.symbol, []), q.points)
            values = self.momentum.get(q.symbol, {})
            for p in q.points:
                if p.time in values:
                    p.momentum = values[p.time]
        for symbol, quote in self.overseas.items():
            if not quote.points:
                continue
            target = snapshot.indexes if symbol == "HZ5017" else snapshot.apac
            cached = next((q for q in target if q.symbol == symbol), None)
            if (
                cached
                and cached.feed.as_of
                and cached.feed.as_of.date().isoformat() != day
            ):
                continue
            points = joined(quote.points, cached.points if cached else [])
            last = points[-1]
            stamp = datetime.combine(
                date.fromisoformat(day), time.fromisoformat(last.time), SHANGHAI
            )
            if cached and cached.feed.as_of and cached.feed.as_of >= stamp:
                cached.points = points
                continue
            quote.points = points
            quote.feed = Feed(status="closed", as_of=stamp)
            quote.price = last.price
            if quote.previous_close:
                quote.change = last.price - quote.previous_close
                quote.change_pct = quote.change / quote.previous_close * 100
            if cached:
                target[target.index(cached)] = quote
            else:
                target.append(quote)


def joined[T: (PricePoint, FlowPoint, BreadthPoint, TurnoverPoint)](
    saved: list[T], tail: list[T]
) -> list[T]:
    if not saved:
        return tail
    points = {p.time: p for p in tail}
    points.update((p.time, p) for p in saved)
    return [points[t] for t in sorted(points)]


def settled(day: date, now: datetime, label: str, market: str = "funding") -> bool:
    if day != now.date():
        return day < now.date()
    for session in SESSIONS.get(market, MAINLAND.continuous):
        end = datetime.combine(day, session.end, SHANGHAI)
        if label <= session.end.strftime("%H:%M") and now >= end + timedelta(minutes=1):
            return True
    return False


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
        self.saved.extend(batch)


def fresh[T: (PricePoint, FlowPoint, BreadthPoint, TurnoverPoint)](
    points: list[T], saved: list[T], final: bool
) -> list[T]:
    known = {p.time for p in saved}
    return [p for p in (points if final else points[:-1]) if p.time not in known]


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
            if q.feed.as_of and q.points and not q.symbol.startswith(("sh", "sz"))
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
            for day in sorted(self.logs)[:-5]:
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
                settled(day, now, funding.points[-1].time),
            )
        for q in [*snapshot.indexes, *snapshot.apac]:
            if not q.points:
                continue
            symbol = q.symbol
            if symbol.startswith(("sh", "sz")):
                if (
                    not q.chart_feed
                    or not q.chart_feed.as_of
                    or q.chart_feed.as_of.date() != day
                ):
                    continue
                values = saved.momentum.get(symbol, {})
                points = (
                    q.points if settled(day, now, q.points[-1].time) else q.points[:-1]
                )
                delta = {
                    p.time: p.momentum
                    for p in points
                    if p.momentum is not None and p.time not in values
                }
                if delta:
                    batch.momentum[symbol] = delta
            elif q.feed.as_of and q.feed.as_of.date() == day:
                market = "Hong Kong" if symbol == "HZ5017" else symbol
                old = saved.overseas.get(symbol)
                new = fresh(
                    q.points,
                    old.points if old else [],
                    settled(day, now, q.points[-1].time, market),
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
            q.symbol.startswith(("sh", "sz"))
            and q.points
            and q.chart_feed
            and q.chart_feed.as_of
            and q.chart_feed.as_of.date().isoformat() == snapshot.trade_date
        ):
            new = fresh(q.points, saved.prices.get(q.symbol, []), False)
            if new:
                batch.prices[q.symbol] = [
                    p.model_copy(update={"momentum": None}) for p in new
                ]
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
