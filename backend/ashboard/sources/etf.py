"""Shared ETF minutes and broad-index turnover alerts."""

import logging
from collections import defaultdict, deque
from datetime import date, datetime, timedelta
from math import isfinite
from statistics import quantiles
from typing import cast

from eltdx import TdxClient
from eltdx.mac import Category, PresetField, SortOrder, SortType
from eltdx.models.kline import KlineBar, KlineSeries

from ashboard.cache_utils import SingleFlightCache
from ashboard.calendar import (
    MAINLAND,
    MAINLAND_MINUTES,
    MINUTE,
    MORNING,
    SHANGHAI,
    bar_index,
)
from ashboard.constants import REVISION_BARS
from ashboard.history import complete_session
from ashboard.instruments import MARKET_PREFIXES
from ashboard.metrics import upstream, upstream_op
from ashboard.models import (
    EtfActivity,
    EtfHit,
    EtfMinute,
    EtfProduct,
    EtfSeries,
    EtfSurge,
    MinutePricePoint,
)
from ashboard.series import coalesce_series
from ashboard.sources.clients import market_pools
from ashboard.sources.minute_bars import extremes, historical_offset, opening_point

ETF_INDEXES = {
    "000300": "沪深300",
    "000905": "中证500",
    "000852": "中证1000",
    "000016": "上证50",
    "000688": "科创50",
    "399006": "创业板指",
    "000510": "中证A500",
    "399673": "创业板50",
}
ETF_CATALOG_LIMIT = 3000
ETF_PAGE = 800
ETF_MIN_SCALE = 5_000_000_000  # Fund assets in yuan.

ETF_SYNC_MINUTES = 3
ETF_SYNC_COUNT = 3
ETF_HISTORY_DAYS = 10
ETF_MIN_AMOUNT = 10_000_000  # Turnover per minute in yuan.
ETF_AMOUNT_PERCENTILE = 95
ETF_WINDOW = 3
ETF_MULTIPLIER = 5
ETF_SPARE_DAYS = 3  # Allow for incomplete sessions in the rolling sample.

ETF_CACHE_SIZE = 256
ETF_RETRY = timedelta(seconds=5)
ETF_COMPLETE_TTL = timedelta(hours=12)

log = logging.getLogger(__name__)
_catalog = SingleFlightCache[date, dict[str, str]]("etf_catalog", 1)
_broad = SingleFlightCache[date, dict[str, EtfProduct]]("etf_broad", 1)
# A review of today's session needs the historical window even if a live tail is cached.
type EtfKey = tuple[date, str, bool]
_cache = SingleFlightCache[EtfKey, EtfSeries]("etf_series", ETF_CACHE_SIZE)


def cached_points() -> int:
    """返回实盘及复盘 ETF 缓存的分钟点数。"""
    return _cache.count_points(lambda line: len(line.points))


@upstream_op("etf_catalog")
def catalog() -> dict[str, str]:
    """按北京时间自然日缓存 ETF 代码与名称。筛选宽基产品用 broad_etfs。"""

    def read() -> dict[str, str]:
        with market_pools.mac.borrow() as client:
            rows = client.get_stock_quotes_list(
                Category.ETF,
                count=ETF_CATALOG_LIMIT,
                sort_type=SortType.CODE,
                sort_order=SortOrder.ASC,
                fields=PresetField.NONE,
            )
        names = {}
        for row in rows:
            if row.market not in MARKET_PREFIXES:
                continue
            symbol = MARKET_PREFIXES[row.market] + row.code
            if not row.name:
                log.warning("eltdx ETF catalog: missing name for %s", symbol)
                continue
            names[symbol] = row.name
        if not names:
            raise ValueError("eltdx ETF catalog returned no named securities")
        return names

    return _catalog.get(datetime.now(SHANGHAI).date(), read)


@upstream_op("etf_broad")
def broad_etfs(day: date) -> dict[str, EtfProduct]:
    """按日筛选跟踪指定宽基指数且规模达标的场内 ETF，排除名称含增强的产品。"""

    def read() -> dict[str, EtfProduct]:
        names = catalog()
        symbols: dict[str, EtfProduct] = {}
        with market_pools.tdx.borrow() as client:
            for index, benchmark in ETF_INDEXES.items():
                # The pooled client's own F10 cache has no trading-day boundary.
                with upstream("tdx"):
                    products = client.helpers.index_etfs(index, refresh=True)
                if not products.rows:
                    raise ValueError(f"eltdx returned no products for {index}")
                for row in products.rows:
                    symbol = row.full_code
                    if (
                        symbol is not None
                        and symbol in names
                        and "增强" not in names[symbol]
                        and row.scale_yuan is not None
                        and isfinite(row.scale_yuan)
                        and row.scale_yuan >= ETF_MIN_SCALE
                    ):
                        symbols[symbol] = EtfProduct(
                            name=names[symbol], benchmark=benchmark
                        )
        return dict(sorted(symbols.items()))

    return _broad.get(day, read)


def summarize(
    rows: list[KlineBar],
    day: date,
    now: datetime,
    previous: EtfSeries | None = None,
    *,
    symbol: str,
) -> EtfSeries:
    """只统计已结束的分钟。增量刷新时传入同日同标的的旧序列，复用历史均值和门槛。"""
    history: dict[date, dict[int, float]] = defaultdict(dict)
    current = []
    opening = previous.opening if previous else None
    completed = MAINLAND.completed_count(day, now)
    for bar in rows:
        stamp = bar.time.date()
        minute = bar_index(bar.time)
        if minute is None or stamp > day:
            continue
        if not isfinite(bar.amount) or bar.amount < 0:
            log.warning(
                "eltdx ETF %s %s invalid amount=%s", symbol, bar.time, bar.amount
            )
            continue
        if stamp < day:
            history[stamp][minute] = bar.amount
            continue
        if minute >= completed:
            continue
        if (
            not isfinite(bar.close)
            or bar.close <= 0
            or bar.volume_lots is None
            or not isfinite(bar.volume_lots)
            or bar.volume_lots < 0
        ):
            log.warning(
                "eltdx ETF %s invalid minute %s price=%s amount=%s volume=%s",
                symbol,
                bar.time,
                bar.close,
                bar.amount,
                bar.volume_lots,
            )
            continue
        if minute == 0:
            opening = opening_point(bar, MinutePricePoint) or opening
        prices = extremes(bar)
        current.append(
            EtfMinute(
                high=prices.high,
                low=prices.low,
                index=minute,
                amount=bar.amount,
                price=bar.close,
                volume_lots=bar.volume_lots,
            )
        )
    if previous:
        means = previous.means
        floor = previous.floor
    else:
        complete = [
            history[d] for d in sorted(history) if len(history[d]) == MAINLAND_MINUTES
        ][-ETF_HISTORY_DAYS:]
        means = []
        floor = None
        if len(complete) == ETF_HISTORY_DAYS:
            # Summing minute means gives exactly the mean of any same-time window.
            means = [
                sum(session[i] for session in complete) / ETF_HISTORY_DAYS
                for i in range(MAINLAND_MINUTES)
            ]
            amounts = (value for session in complete for value in session.values())
            percentile = quantiles(amounts, n=100, method="inclusive")
            floor = max(ETF_MIN_AMOUNT, percentile[ETF_AMOUNT_PERCENTILE - 1])
    return EtfSeries(
        symbol=symbol,
        trade_date=day,
        points=coalesce_series(
            previous.points if previous else [], current, key=lambda p: p.index
        ),
        opening=opening,
        means=means,
        floor=floor,
    )


def volume_hits(
    line: EtfSeries,
    previous: EtfSeries | None = None,
    previous_hits: list[EtfHit] | None = None,
) -> list[EtfHit]:
    """复用同日同标的未变前缀的放量结果，从首个补点或修订处重建连续窗口。"""
    if line.floor is None:
        return []
    start = 0
    hits = []
    if (
        previous is not None
        and previous_hits is not None
        and previous.floor == line.floor
        and previous.means == line.means
    ):
        # coalesce_series 保留未替换的分钟对象，补缺或修订都会打断共享前缀。
        for old, new in zip(previous.points, line.points, strict=False):
            if old is not new:
                break
            start += 1
        if start:
            last = line.points[start - 1].index
            hits = [hit for hit in previous_hits if hit.index <= last]

    window: deque[EtfMinute] = deque(maxlen=ETF_WINDOW)
    for offset in range(max(0, start - ETF_WINDOW + 1), len(line.points)):
        point = line.points[offset]
        if window and point.index != window[-1].index + 1:
            window.clear()
        window.append(point)
        if offset < start:
            continue
        minimum = min(bar.amount for bar in window)
        if minimum <= line.floor:
            continue
        amount = sum(bar.amount for bar in window)
        mean = sum(line.means[bar.index] for bar in window)
        if amount >= ETF_MULTIPLIER * mean:
            hits.append(
                EtfHit(
                    index=point.index,
                    minutes=len(window),
                    amount=amount,
                    minimum=minimum,
                    ratio=amount / mean if mean else None,
                )
            )
    return hits


def synchronous_volume(
    rows: list[EtfActivity], roster: dict[str, EtfProduct]
) -> list[EtfSurge]:
    """按每段连续放量的起点统计同步放量，同一窗口内按标的去重，午休后重新计数。"""
    starts: dict[int, list[str]] = defaultdict(list)
    for row in rows:
        previous = -2
        for hit in row.hits:
            if hit.index != previous + 1:
                starts[hit.index].append(row.target.symbol)
            previous = hit.index

    if not starts:
        return []

    # Rebuild from confirmed starts so late bars and historical reviews agree.
    result: list[EtfSurge] = []
    recent: dict[str, int] = {}
    morning = MORNING.minutes[1] - MORNING.minutes[0]
    stop = min(max(r.latest for r in rows) + 1, max(starts) + ETF_SYNC_MINUTES)
    for index in range(min(starts), stop):
        if index == morning:
            recent.clear()
        recent = {s: at for s, at in recent.items() if index - at < ETF_SYNC_MINUTES}
        recent.update(dict.fromkeys(starts.get(index, []), index))
        if len(recent) < ETF_SYNC_COUNT:
            continue
        if result and result[-1].end == index - 1 and index != morning:
            result[-1].end = index
            continue
        benchmarks = {roster[s].benchmark for s in recent}
        result.append(
            EtfSurge(
                index=index,
                end=index,
                starts=recent.copy(),
                benchmarks=sorted(b for b in benchmarks if b)
                if None not in benchmarks
                else [],
            )
        )
    return result


def _minute_bars(
    client: TdxClient, codes: list[str], offset: int, count: int
) -> dict[str, list[KlineBar]]:
    rows: dict[str, list[KlineBar]] = defaultdict(list)
    for start in range(0, count, ETF_PAGE):
        with upstream("tdx"):
            batch = cast(
                dict[str, KlineSeries],
                client.bars.get(
                    codes,
                    kind="stock",
                    period="1min",
                    start=offset + start,
                    count=min(ETF_PAGE, count - start),
                ),
            )
        for symbol, series in batch.items():
            rows[symbol].extend(series.bars)
    return rows


def _expires_at(data: EtfSeries, completed: int, now: datetime) -> datetime:
    if completed and (not data.points or data.points[-1].index < completed - 1):
        return now + ETF_RETRY
    if complete_session(data):
        return now + ETF_COMPLETE_TTL
    return now.replace(second=0, microsecond=0) + MINUTE


@upstream_op("etf_series")
def etf_days(day: date, symbols: list[str], historical: bool) -> dict[str, EtfSeries]:
    """批量读取 ETF 分时。复盘即使选中今天也要开启 historical，单独加载历史窗口。"""
    names = catalog()
    now = datetime.now(SHANGHAI)
    completed = MAINLAND.completed_count(day, now)

    def load(
        missing: dict[EtfKey, EtfSeries | None],
    ) -> dict[EtfKey, EtfSeries]:
        cold = []
        warm = {}
        for (_, symbol, _), data in missing.items():
            if data is None:
                cold.append(symbol)
            else:
                warm[symbol] = data
        result = {}
        with market_pools.tdx.borrow() as client:
            offset = historical_offset(client, day) if historical else 0
            if offset is None:
                return {}
            start_count = min((len(data.points) for data in warm.values()), default=0)
            refresh = min(
                MAINLAND_MINUTES, max(0, completed - start_count) + REVISION_BARS
            )
            for codes, count in (
                (cold, (ETF_HISTORY_DAYS + ETF_SPARE_DAYS) * MAINLAND_MINUTES),
                (list(warm), refresh),
            ):
                if not codes:
                    continue
                rows = _minute_bars(client, codes, offset, count)
                for symbol in codes:
                    if symbol not in rows:
                        log.warning(
                            "eltdx ETF minutes missing for %s on %s", symbol, day
                        )
                        continue
                    result[day, symbol, historical] = summarize(
                        rows[symbol], day, now, warm.get(symbol), symbol=symbol
                    )
        return result

    data = _cache.get_many(
        ((day, symbol, historical) for symbol in symbols if symbol in names),
        load,
        reuse_previous=not historical,
        ttl=lambda value: (
            _expires_at(value, completed, now) - datetime.now(SHANGHAI)
        ).total_seconds(),
    )
    return {value.symbol: value for value in data.values()}
