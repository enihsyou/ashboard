"""On-demand, shared ETF minutes for the dashboard and the alert editor."""

from collections import defaultdict
from datetime import date, datetime, timedelta
from threading import Lock
from typing import cast

from eltdx import TdxClient
from eltdx.mac import Category, PresetField, SortOrder, SortType
from eltdx.models.kline import KlineBar, KlineSeries

from ashboard.models import EtfDay, EtfMinute
from ashboard.schedule import SHANGHAI
from ashboard.sources.clients import market_pools
from ashboard.sources.review import DAYS, MINUTES
from ashboard.sources.totals import MARKET_PREFIXES

HISTORY = 20
PAGE = 800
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
                    count=3000,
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


def minute_index(bar: KlineBar) -> int | None:
    clock = bar.time.hour * 60 + bar.time.minute
    if clock == 780:  # TDX sometimes timestamps the 11:30 close at 13:00.
        return 119
    if 570 < clock <= 690:
        return clock - 571
    if 780 < clock <= 900:
        return clock - 661
    return None


def completed_count(day: date, now: datetime) -> int:
    if day != now.date():
        return MINUTES if day < now.date() else 0
    clock = now.hour * 60 + now.minute
    return sum(max(0, min(120, clock - start)) for start in (570, 780))


def summarize(
    rows: list[KlineBar], day: date, now: datetime, previous: EtfDay | None = None
) -> EtfDay:
    history: dict[date, dict[int, float]] = defaultdict(dict)
    current = {p.index: p for p in previous.points} if previous else {}
    completed = completed_count(day, now)
    for bar in rows:
        stamp = bar.time.date()
        minute = minute_index(bar)
        if minute is None or stamp > day:
            continue
        if stamp < day:
            history[stamp][minute] = bar.amount
        elif minute < completed:
            current[minute] = EtfMinute(
                index=minute,
                amount=bar.amount,
                price=bar.close,
                volume_lots=bar.volume_lots,
            )
    if previous:
        means = previous.means
    else:
        complete = [history[d] for d in sorted(history) if len(history[d]) == MINUTES][
            -HISTORY:
        ]
        # Summing minute means gives exactly the mean of any same-time window.
        means = (
            [sum(session[i] for session in complete) / HISTORY for i in range(MINUTES)]
            if len(complete) == HISTORY
            else []
        )
    return EtfDay(points=[current[i] for i in sorted(current)], means=means)


def _historical_offset(client: TdxClient, day: date) -> int | None:
    daily = cast(
        KlineSeries,
        client.bars.get("sh000001", kind="index", period="day", count=DAYS + 2),
    )
    dates = [bar.time.date() for bar in daily.bars]
    if day not in dates:
        return None
    # The most recent trading day may still be incomplete.
    return max(0, sum(stamp > day for stamp in dates) - 1) * MINUTES


def _minute_bars(
    client: TdxClient, codes: list[str], offset: int, count: int
) -> dict[str, list[KlineBar]]:
    rows: dict[str, list[KlineBar]] = defaultdict(list)
    for start in range(0, count, PAGE):
        batch = cast(
            dict[str, KlineSeries],
            client.bars.get(
                codes,
                kind="stock",
                period="1min",
                start=offset + start,
                count=min(PAGE, count - start),
            ),
        )
        for symbol, series in batch.items():
            rows[symbol].extend(series.bars)
    return rows


def _expires_at(data: EtfDay, completed: int, now: datetime) -> datetime:
    if completed and (not data.points or data.points[-1].index < completed - 1):
        return now + timedelta(seconds=5)
    if len(data.points) == MINUTES:
        return now + timedelta(hours=12)
    return now.replace(second=0, microsecond=0) + timedelta(minutes=1)


def load(
    day: date, symbols: list[str], now: datetime, historical: bool
) -> dict[str, EtfDay]:
    result: dict[str, EtfDay] = {}
    cold: list[str] = []
    warm: dict[str, EtfDay] = {}
    completed = completed_count(day, now)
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
        refresh = min(MINUTES, max(2, completed - start_count + 2))
        for codes, count in ((cold, (HISTORY + 3) * MINUTES), (list(warm), refresh)):
            if not codes:
                continue
            rows = _minute_bars(client, codes, offset, count)
            for symbol, bars in rows.items():
                key = (day, symbol)
                data = summarize(bars, day, now, warm.get(symbol))
                if key not in _cache and len(_cache) >= 256:
                    _cache.pop(next(iter(_cache)))
                _cache[key] = _expires_at(data, completed, now), data
                result[symbol] = data
    return result


def etf_days(day: date, symbols: list[str], historical: bool) -> dict[str, EtfDay]:
    names = catalog()
    codes = list(dict.fromkeys(symbol for symbol in symbols if symbol in names))
    with _lock:
        return load(day, codes, datetime.now(SHANGHAI), historical)
