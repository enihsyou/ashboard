import logging
from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import replace
from datetime import date, datetime
from math import ceil, floor, isfinite
from statistics import fmean, median

from eltdx import TdxClient
from eltdx.models.kline import KlineBar
from eltdx.models.minute import MinuteSeries
from eltdx.models.quote import CategoryQuoteRecord

from ashboard.calendar import mainland_label, opening_auction, quote_status
from ashboard.constants import MINUTE
from ashboard.instruments import MAINLAND_MARKETS, price_change
from ashboard.models import (
    BreadthBin,
    BreadthCounts,
    BreadthDistribution,
    BreadthDistributionStats,
    BreadthPoint,
    Feed,
    TurnoverPoint,
    UpDownCount,
)
from ashboard.sources.clients import request

DISTRIBUTION_EDGE = 10

log = logging.getLogger(__name__)

# Main boards (Shanghai and Shenzhen), ChiNext and STAR Market.
MARKET_INDEXES = ("sh880011", "sh880031", "sh880041")
BREADTH_INDEXES = ("sh880015", "sh880035", "sh880045")
LIMIT_INDEXES = ("sh880016", "sh880036", "sh880046")


def breadth_counts(client: TdxClient, now: datetime) -> BreadthCounts | None:
    # TDX encodes advances, declines and unchanged counts in last/open/low.
    rows = request(
        "market statistics",
        lambda: client.quotes.legacy([*BREADTH_INDEXES, *LIMIT_INDEXES]),
        source="tdx",
    )
    quotes = {"sh" + row.code: row for row in rows or []}
    if not all(key in quotes and quotes[key].high_price for key in BREADTH_INDEXES):
        log.warning(
            "eltdx incomplete breadth counts for %s, received %s",
            BREADTH_INDEXES,
            list(quotes),
        )
        return None
    boards = [quotes[key] for key in BREADTH_INDEXES]
    up = round(sum(row.last_price for row in boards))
    down = round(sum(row.open_price for row in boards))
    flat = round(sum(row.low_price for row in boards))
    if missing := set(LIMIT_INDEXES) - quotes.keys():
        log.warning("eltdx incomplete limit counts, missing %s", sorted(missing))
        return None
    if not (up or down or flat) and opening_auction(now):
        return None
    if min(up, down, flat) < 0 or not (up or down or flat):
        log.warning("eltdx invalid breadth up=%d down=%d flat=%d", up, down, flat)
        return None
    return BreadthCounts(
        feed=market_feed(now),
        movers=UpDownCount(up=up, down=down),
        flat=flat,
        limits=UpDownCount(
            up=sum(round(quotes[key].last_price) for key in LIMIT_INDEXES),
            down=sum(round(quotes[key].open_price) for key in LIMIT_INDEXES),
        ),
    )


def sh_sz_bars(
    main: Sequence[KlineBar], growth: Sequence[KlineBar], star: Sequence[KlineBar]
) -> list[KlineBar]:
    """从三个板块最晚的起点开始汇总，遇到板块缺失或成交额无效就停止。"""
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
        if any(not isfinite(bar.amount) or bar.amount < 0 for bar in bars):
            log.warning(
                "eltdx invalid board turnover at %s: %s",
                stamp,
                dict(zip(MARKET_INDEXES, [bar.amount for bar in bars], strict=True)),
            )
            break
        up = [b.up_count for b in bars if b.up_count is not None]
        down = [b.down_count for b in bars if b.down_count is not None]
        result.append(
            replace(
                bars[0],
                amount=sum(b.amount for b in bars),
                up_count=sum(up) if len(up) == len(bars) else None,
                down_count=sum(down) if len(down) == len(bars) else None,
            )
        )
    return result


def limit_points(series: dict[str, MinuteSeries]) -> dict[str, UpDownCount]:
    """按分钟汇总三个板块的涨跌停家数，只采用对齐的数据。"""
    # TDX encodes sealed stocks in the price and average fields, with 0.01 for zero.
    boards = [series[symbol].points for symbol in LIMIT_INDEXES if symbol in series]
    if len(boards) != len(LIMIT_INDEXES):
        log.warning(
            "eltdx limit counts missing %s", sorted(set(LIMIT_INDEXES) - series.keys())
        )
        return {}
    result = {}
    for rows in zip(*boards):
        labels = {mainland_label(row.time_label) for row in rows}
        if len(labels) != 1:
            log.warning(
                "eltdx limit minutes misaligned for %s: %s", LIMIT_INDEXES, labels
            )
            break
        label = labels.pop()
        if label is None:
            continue
        declines = [row.avg_price for row in rows if row.avg_price is not None]
        if len(declines) == len(rows):
            result[label] = UpDownCount(
                up=sum(round(row.price) for row in rows),
                down=sum(round(value) for value in declines),
            )
    return result


def breadth_points(bars: Sequence[KlineBar]) -> list[BreadthPoint]:
    return [
        BreadthPoint(
            time=bar.time.strftime("%H:%M"),
            movers=UpDownCount(up=bar.up_count, down=bar.down_count),
        )
        for bar in bars
        if bar.up_count is not None and bar.down_count is not None
    ]


def turnover_points(today: Sequence[KlineBar]) -> list[TurnoverPoint]:
    """按时间顺序累加单日成交额，只有相邻自然分钟才计算分钟成交额之差。"""
    points: list[TurnoverPoint] = []
    cumulative = 0.0
    for index, bar in enumerate(today):
        cumulative += bar.amount
        time = bar.time.strftime("%H:%M")
        previous_bar = today[index - 1] if index else None
        minute_change = (
            bar.amount - previous_bar.amount
            if previous_bar and bar.time - previous_bar.time == MINUTE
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
    quotes: Sequence[CategoryQuoteRecord], feed: Feed
) -> BreadthDistribution:
    counts: Counter[int] = Counter()
    changes: list[float] = []
    limit = DISTRIBUTION_EDGE + 1
    for quote in quotes:
        if quote.market_id not in MAINLAND_MARKETS:
            continue
        previous = quote.pre_close_price
        last = quote.last_price
        traded = quote.total_hand > 0
        # TDX can report an indicative opening amount before the auction creates any trades.
        has_open_amount = quote.open_amount > 0
        if previous <= 0 or last <= 0 or not (traded or has_open_amount):
            continue
        _, pct = price_change(last, previous, "stock")
        if not isfinite(pct):
            log.warning(
                "eltdx %s invalid distribution quote %s / %s",
                quote.full_code,
                last,
                previous,
            )
            continue
        changes.append(pct)
        bucket = ceil(pct) if pct > 0 else floor(pct)
        counts[max(-limit, min(limit, bucket))] += 1

    stats = (
        BreadthDistributionStats(mean_pct=fmean(changes), median_pct=median(changes))
        if changes
        else None
    )
    return BreadthDistribution(feed=feed, bins=_distribution_bins(counts), stats=stats)


def _distribution_bins(counts: Counter[int]) -> list[BreadthBin]:
    edge = DISTRIBUTION_EDGE
    bins = []
    limit = edge + 1
    for level in range(limit, -limit - 1, -1):
        if level > edge:
            label, interval = f">+{edge}%", f"(+{edge}%, +∞)"
        elif level > 0:
            label, interval = f"+{level}%", f"({level - 1:+d}%, +{level}%]"
        elif level == 0:
            label = interval = "0%"
        elif level >= -edge:
            label, interval = f"{level}%", f"[{level}%, {level + 1}%)"
        else:
            label, interval = f"<-{edge}%", f"(-∞, -{edge}%)"
        bins.append(
            BreadthBin(
                label=label,
                range=interval,
                count=counts[level],
                direction="up" if level > 0 else "down" if level < 0 else "neutral",
            )
        )
    return bins


def latest_session(bars: Sequence[KlineBar]) -> tuple[list[KlineBar], list[KlineBar]]:
    """按日期拆出最近两场交易，最新交易日在前，缺失的场次返回空列表。"""
    sessions: defaultdict[date, list[KlineBar]] = defaultdict(list)
    for bar in bars:
        sessions[bar.time.date()].append(bar)
    dates = sorted(sessions)
    if not dates:
        return [], []
    return sessions[dates[-1]], sessions[dates[-2]] if len(dates) > 1 else []


def market_feed(now: datetime, observed: datetime | None = None) -> Feed:
    """用实际观测时间标记内地行情状态，竞价阶段按非连续交易处理。"""
    # The opening auction is collected but does not count as live continuous trading.
    return Feed(
        state=quote_status(now, observed),
        as_of=observed,
    )
