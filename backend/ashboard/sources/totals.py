from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import replace
from datetime import date, datetime, timedelta
from math import ceil, floor, isfinite
from statistics import fmean, median

from eltdx.mac.models import MacQuoteField
from eltdx.models.kline import KlineBar
from eltdx.models.minute import MinuteSeries

from ashboard.models import (
    MARKET_SCOPE,
    BreadthBin,
    BreadthDistribution,
    BreadthDistributionStats,
    BreadthPoint,
    Feed,
    TurnoverPoint,
)
from ashboard.schedule import MAINLAND, quote_status

# Main boards (Shanghai and Shenzhen), ChiNext and STAR Market.
MARKET_INDEXES = ("sh880011", "sh880031", "sh880041")
BREADTH_INDEXES = ("sh880015", "sh880035", "sh880045")
LIMIT_INDEXES = ("sh880016", "sh880036", "sh880046")
MAINLAND_MARKETS = {0: "深", 1: "沪"}
MARKET_PREFIXES = {0: "sz", 1: "sh"}


def sh_sz_bars(
    main: Sequence[KlineBar], growth: Sequence[KlineBar], star: Sequence[KlineBar]
) -> list[KlineBar]:
    # Boards can roll to the next minute separately. Never sum a partial minute.
    by_time = [{bar.time: bar for bar in rows} for rows in (main, growth, star)]
    if not all(by_time):
        return []
    start = max(min(rows) for rows in by_time)
    result: list[KlineBar] = []
    for stamp in sorted(set().union(*by_time)):
        if stamp < start:
            continue
        if not all(stamp in rows for rows in by_time):
            break
        bars = [rows[stamp] for rows in by_time]
        up = [b.up_count for b in bars if b.up_count is not None]
        down = [b.down_count for b in bars if b.down_count is not None]
        result.append(
            replace(
                bars[0],
                amount=sum(b.amount for b in bars),
                up_count=sum(up) if len(up) == 3 else None,
                down_count=sum(down) if len(down) == 3 else None,
            )
        )
    return result


def limit_points(series: dict[str, MinuteSeries]) -> list[BreadthPoint]:
    # TDX encodes sealed stocks in the price and average fields, with 0.01 for zero.
    boards = [series[symbol].points for symbol in LIMIT_INDEXES if symbol in series]
    if len(boards) != len(LIMIT_INDEXES):
        return []
    result = []
    for rows in zip(*boards):
        if len({row.time_label for row in rows}) != 1:
            break
        declines = [row.avg_price for row in rows if row.avg_price is not None]
        if len(declines) == len(rows):
            result.append(BreadthPoint(
                time=rows[0].time_label,
                up=sum(round(row.price) for row in rows),
                down=sum(round(value) for value in declines),
            ))
    return result


def breadth_points(bars: Sequence[KlineBar]) -> list[BreadthPoint]:
    return [
        BreadthPoint(
            time=bar.time.strftime("%H:%M"), up=bar.up_count, down=bar.down_count
        )
        for bar in bars
        if bar.up_count is not None and bar.down_count is not None
    ]


def turnover_points(today: Sequence[KlineBar]) -> list[TurnoverPoint]:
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
                total=cumulative,
                minute=bar.amount,
                minute_change=minute_change,
            )
        )
    return points


def percent_distribution(
    quotes: Sequence[MacQuoteField], feed: Feed
) -> BreadthDistribution:
    counts: Counter[int] = Counter()
    changes: list[float] = []
    for quote in quotes:
        if quote.market not in MAINLAND_MARKETS:
            continue
        previous = float(quote.fields.get("pre_close", 0))
        last = float(quote.fields.get("close", 0))
        traded = int(quote.fields.get("vol", 0)) > 0
        # TDX can report an indicative opening amount before the auction creates any trades.
        has_open_amount = float(quote.fields.get("open_amount", 0)) > 0
        if previous <= 0 or last <= 0 or not (traded or has_open_amount):
            continue
        pct = round((last / previous - 1) * 100, 5)
        if not isfinite(pct):
            continue
        changes.append(pct)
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
    stats = (
        BreadthDistributionStats(mean_pct=fmean(changes), median_pct=median(changes))
        if changes
        else None
    )
    return BreadthDistribution(feed=feed, bins=bins, stats=stats)


def latest_session(bars: Sequence[KlineBar]) -> tuple[list[KlineBar], list[KlineBar]]:
    sessions: defaultdict[date, list[KlineBar]] = defaultdict(list)
    for bar in bars:
        sessions[bar.time.date()].append(bar)
    dates = sorted(sessions)
    if not dates:
        return [], []
    return sessions[dates[-1]], sessions[dates[-2]] if len(dates) > 1 else []


def market_feed(now: datetime, observed: datetime | None = None) -> Feed:
    # The opening auction is collected but does not count as live continuous trading.
    return Feed(
        status=quote_status(now, observed, MAINLAND.continuous),
        scope=MARKET_SCOPE,
        as_of=observed,
    )
