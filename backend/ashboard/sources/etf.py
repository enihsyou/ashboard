"""On-demand, shared ETF minutes for the dashboard and the alert editor."""

import logging
from collections import defaultdict
from datetime import date, datetime
from math import isfinite
from typing import cast

from eltdx import TdxClient
from eltdx.mac import Category, PresetField, SortOrder, SortType
from eltdx.models.kline import KlineBar, KlineSeries

from ashboard.cache_utils import SingleFlightCache
from ashboard.calendar import MAINLAND, MAINLAND_MINUTES, SHANGHAI, bar_index
from ashboard.constants import (
    ETF_CACHE_SIZE,
    ETF_CATALOG_LIMIT,
    ETF_COMPLETE_TTL,
    ETF_HISTORY_DAYS,
    ETF_PAGE,
    ETF_RETRY,
    ETF_SPARE_DAYS,
    MINUTE,
    REVISION_BARS,
)
from ashboard.history import complete_session
from ashboard.instruments import MARKET_PREFIXES
from ashboard.models import EtfMinute, EtfSeries
from ashboard.series import coalesce_series
from ashboard.sources.clients import market_pools
from ashboard.sources.minute_bars import historical_offset

log = logging.getLogger(__name__)
_catalog = SingleFlightCache[date, dict[str, str]](1)
# A review of today's session needs the historical window even if a live tail is cached.
type EtfKey = tuple[date, str, bool]
_cache = SingleFlightCache[EtfKey, EtfSeries](ETF_CACHE_SIZE)


def catalog() -> dict[str, str]:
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


def summarize(
    rows: list[KlineBar],
    day: date,
    now: datetime,
    previous: EtfSeries | None = None,
    *,
    symbol: str,
) -> EtfSeries:
    history: dict[date, dict[int, float]] = defaultdict(dict)
    current = []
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
    return EtfSeries(
        symbol=symbol,
        trade_date=day,
        points=coalesce_series(
            previous.points if previous else [], current, key=lambda p: p.index
        ),
        means=means,
    )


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


def _expires_at(data: EtfSeries, completed: int, now: datetime) -> datetime:
    if completed and (not data.points or data.points[-1].index < completed - 1):
        return now + ETF_RETRY
    if complete_session(data):
        return now + ETF_COMPLETE_TTL
    return now.replace(second=0, microsecond=0) + MINUTE


def etf_days(day: date, symbols: list[str], historical: bool) -> dict[str, EtfSeries]:
    names = catalog()
    now = datetime.now(SHANGHAI)
    completed = MAINLAND.completed_count(day, now)

    def load(
        missing: dict[EtfKey, EtfSeries | None],
    ) -> dict[EtfKey, EtfSeries]:
        cold = []
        warm = {}
        for (_, symbol, _), data in missing.items():
            if data is None or historical:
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
        ttl=lambda value: (
            _expires_at(value, completed, now) - datetime.now(SHANGHAI)
        ).total_seconds(),
    )
    return {value.symbol: value for value in data.values()}
