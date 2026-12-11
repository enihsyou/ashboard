from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from datetime import datetime, timedelta
from math import ceil, floor, isfinite

from eltdx.mac.models import MacQuoteField
from eltdx.models.kline import KlineBar

from ashboard.models import BreadthBin, BreadthPoint, Feed, TurnoverPoint
from ashboard.schedule import MAINLAND

MARKET_SCOPE = "沪深京"
MAINLAND_MARKETS = {0: "深", 1: "沪", 2: "京"}
MARKET_PREFIXES = {0: "sz", 1: "sh", 2: "bj"}


def breadth_points(bars: Sequence[KlineBar]) -> list[BreadthPoint]:
    return [
        BreadthPoint(
            time=bar.time.strftime("%H:%M"), up=bar.up_count, down=bar.down_count
        )
        for bar in bars
        if bar.up_count is not None and bar.down_count is not None
    ]


def turnover_points(
    today: Sequence[KlineBar], prior: Sequence[KlineBar]
) -> list[TurnoverPoint]:
    previous_slots: dict[str, float] = {}
    previous_total = 0.0
    for bar in prior:
        previous_total += bar.amount
        previous_slots[bar.time.strftime("%H:%M")] = previous_total

    points: list[TurnoverPoint] = []
    cumulative = 0.0
    for index, bar in enumerate(today):
        cumulative += bar.amount
        time = bar.time.strftime("%H:%M")
        previous_bar = today[index - 1] if index else None
        minute_change = (
            bar.amount - previous_bar.amount
            if previous_bar and bar.time - previous_bar.time == timedelta(minutes=1)
            else None
        )
        points.append(
            TurnoverPoint(
                time=time,
                today=cumulative,
                previous=previous_slots.pop(time, None),
                minute=bar.amount,
                minute_change=minute_change,
            )
        )
    points.extend(
        TurnoverPoint(time=time, previous=amount)
        for time, amount in previous_slots.items()
    )
    return sorted(points, key=lambda point: point.time)


def percent_bins(quotes: Sequence[MacQuoteField]) -> list[BreadthBin]:
    counts: Counter[int] = Counter()
    for quote in quotes:
        previous = float(quote.fields.get("pre_close", 0))
        last = float(quote.fields.get("close", 0))
        if previous <= 0 or last <= 0 or int(quote.fields.get("vol", 0)) <= 0:
            continue
        pct = round((last / previous - 1) * 100, 5)
        if not isfinite(pct):
            continue
        if pct > 10:
            bucket = 11
        elif pct < -10:
            bucket = -11
        else:
            bucket = ceil(pct) if pct > 0 else floor(pct)
        counts[bucket] += 1

    bins = [
        BreadthBin(label=">+10%", range="(+10%, +∞)", count=counts[11], direction="up")
    ]
    for edge in range(10, 0, -1):
        interval = f"({edge - 1:+d}%, +{edge}%]"
        bins.append(
            BreadthBin(
                label=f"+{edge}%", range=interval, count=counts[edge], direction="up"
            )
        )

    bins.append(
        BreadthBin(label="0%", range="0%", count=counts[0], direction="neutral")
    )
    for edge in range(-1, -11, -1):
        interval = f"[{edge}%, {edge + 1}%)"
        bins.append(
            BreadthBin(
                label=f"{edge}%", range=interval, count=counts[edge], direction="down"
            )
        )
    bins.append(
        BreadthBin(
            label="<-10%", range="(-∞, -10%)", count=counts[-11], direction="down"
        )
    )
    return bins


def latest_session(bars: Sequence[KlineBar]) -> tuple[list[KlineBar], list[KlineBar]]:
    dates = sorted({bar.time.date() for bar in bars})
    if not dates:
        return [], []
    today = [bar for bar in bars if bar.time.date() == dates[-1]]
    prior = [bar for bar in bars if len(dates) > 1 and bar.time.date() == dates[-2]]
    return today, prior


def trading_phase(now: datetime, last_minute: datetime | None):
    if now.weekday() >= 5 or now.hour >= 15:
        return "closed"
    hhmm = now.hour * 100 + now.minute
    if hhmm < 930:
        return "preopen" if hhmm >= 915 else "closed"
    if last_minute is None or last_minute.date() != now.date():
        return "unknown"
    return "break" if 1130 <= hhmm < 1300 else "open"


def market_feed(now: datetime, observed: datetime | None = None) -> Feed:
    if now.weekday() >= 5 or not any(
        start <= now.time() < end for start, end in MAINLAND[1:]
    ):
        status = "closed"
    elif observed is None:
        status = "partial"
    elif now - observed > timedelta(minutes=2):
        status = "delayed"
    else:
        status = "live"
    return Feed(status=status, scope=MARKET_SCOPE, as_of=observed)
