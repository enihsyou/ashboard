"""On-demand, shared ETF minutes for the dashboard and the alert editor."""

from collections import defaultdict
from datetime import date, datetime
from threading import Lock
from typing import cast

from eltdx import TdxClient
from eltdx.mac import Category, PresetField, SortOrder, SortType
from eltdx.models.kline import KlineBar, KlineSeries

from ashboard.calendar import MAINLAND, MAINLAND_MINUTES, SHANGHAI, bar_index
from ashboard.constants import (
    ETF_CACHE_SIZE,
    ETF_CATALOG_LIMIT,
    ETF_COMPLETE_TTL,
    ETF_HISTORY_DAYS,
    ETF_PAGE,
    ETF_RETRY,
    MINUTE,
    REVIEW_DAYS,
    REVIEW_SESSIONS,
    REVISION_BARS,
)
from ashboard.instruments import MARKET_PREFIXES, SHANGHAI_INDEX
from ashboard.models import EtfDay, EtfMinute
from ashboard.series import coalesce_series
from ashboard.sources.clients import market_pools

_lock = Lock()
_catalog_lock = Lock()
_catalog: dict[str, str] = {}
_catalog_date: date | None = None
_cache: dict[tuple[date, str], tuple[datetime, EtfDay]] = {}


def catalog() -> dict[str, str]:
    global _catalog, _catalog_date
    today = datetime.now(SHANGHAI).date()
    with _catalog_lock:
        if _catalog_date != today:
            with market_pools.mac.borrow() as client:
                rows = client.get_stock_quotes_list(
                    Category.ETF,
                    count=ETF_CATALOG_LIMIT,
                    sort_type=SortType.CODE,
                    sort_order=SortOrder.ASC,
                    fields=PresetField.NONE,
                )
            names = {
                MARKET_PREFIXES[row.market] + row.code: row.name
                for row in rows
                if row.market in MARKET_PREFIXES
            }
            if names:
                _catalog, _catalog_date = names, today
        return _catalog


def summarize(
    rows: list[KlineBar], day: date, now: datetime, previous: EtfDay | None = None
) -> EtfDay:
    history: dict[date, dict[int, float]] = defaultdict(dict)
    current = []
    completed = MAINLAND.completed_count(day, now)
    for bar in rows:
        stamp = bar.time.date()
        minute = bar_index(bar.time)
        if minute is None or stamp > day:
            continue
        if stamp < day:
            history[stamp][minute] = bar.amount
        elif minute < completed:
            current.append(
                EtfMinute(
                    index=minute,
                    amount=bar.amount,
                    price=bar.close,
                    volume_lots=bar.volume_lots,
                )
            )
    if previous:
        means = previous.means
    else:
        complete = [
            history[d] for d in sorted(history) if len(history[d]) == MAINLAND_MINUTES
        ][-ETF_HISTORY_DAYS:]
        # Summing minute means gives exactly the mean of any same-time window.
        means = (
            [
                sum(session[i] for session in complete) / ETF_HISTORY_DAYS
                for i in range(MAINLAND_MINUTES)
            ]
            if len(complete) == ETF_HISTORY_DAYS
            else []
        )
    return EtfDay(
        points=coalesce_series(
            previous.points if previous else [], current, key=lambda p: p.index
        ),
        means=means,
    )


def _historical_offset(client: TdxClient, day: date) -> int | None:
    daily = cast(
        KlineSeries,
        client.bars.get(
            SHANGHAI_INDEX, kind="index", period="day", count=REVIEW_DAYS + 2
        ),
    )
    dates = [bar.time.date() for bar in daily.bars]
    if day not in dates:
        return None
    # The most recent trading day may still be incomplete.
    return max(0, sum(stamp > day for stamp in dates) - 1) * MAINLAND_MINUTES


def _minute_bars(
    client: TdxClient, codes: list[str], offset: int, count: int
) -> dict[str, list[KlineBar]]:
    rows: dict[str, list[KlineBar]] = defaultdict(list)
    for start in range(0, count, ETF_PAGE):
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


def _expires_at(data: EtfDay, completed: int, now: datetime) -> datetime:
    if completed and (not data.points or data.points[-1].index < completed - 1):
        return now + ETF_RETRY
    if len(data.points) == MAINLAND_MINUTES:
        return now + ETF_COMPLETE_TTL
    return now.replace(second=0, microsecond=0) + MINUTE


def load(
    day: date, symbols: list[str], now: datetime, historical: bool
) -> dict[str, EtfDay]:
    result: dict[str, EtfDay] = {}
    cold: list[str] = []
    warm: dict[str, EtfDay] = {}
    completed = MAINLAND.completed_count(day, now)
    for symbol in symbols:
        cached = _cache.get((day, symbol))
        if cached and cached[0] > now:
            result[symbol] = cached[1]
        elif cached and not historical:
            warm[symbol] = cached[1]
        else:
            cold.append(symbol)
    if not cold and not warm:
        return result

    with market_pools.tdx.borrow() as client:
        offset = _historical_offset(client, day) if historical else 0
        if offset is None:
            return {}
        # Include the previous close and the forming bar. Fill any missed minutes.
        start_count = min((len(data.points) for data in warm.values()), default=0)
        refresh = min(MAINLAND_MINUTES, max(0, completed - start_count) + REVISION_BARS)
        for codes, count in (
            (cold, (ETF_HISTORY_DAYS + REVIEW_SESSIONS) * MAINLAND_MINUTES),
            (list(warm), refresh),
        ):
            if not codes:
                continue
            rows = _minute_bars(client, codes, offset, count)
            for symbol, bars in rows.items():
                key = (day, symbol)
                data = summarize(bars, day, now, warm.get(symbol))
                if key not in _cache and len(_cache) >= ETF_CACHE_SIZE:
                    _cache.pop(next(iter(_cache)))
                _cache[key] = _expires_at(data, completed, now), data
                result[symbol] = data
    return result


def etf_days(day: date, symbols: list[str], historical: bool) -> dict[str, EtfDay]:
    names = catalog()
    codes = list(dict.fromkeys(symbol for symbol in symbols if symbol in names))
    with _lock:
        return load(day, codes, datetime.now(SHANGHAI), historical)
