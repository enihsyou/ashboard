import logging
from collections.abc import Iterable, Iterator
from dataclasses import replace
from datetime import date, datetime
from math import isfinite
from typing import cast

from eltdx import TdxClient
from eltdx.models.kline import KlineBar, KlineSeries

from ashboard.calendar import (
    FIRST_BAR,
    MAINLAND_MINUTES,
    mainland_bar_time,
    minute_bar_count,
)
from ashboard.constants import REVIEW_LOOKBACK
from ashboard.instruments import SHANGHAI_INDEX
from ashboard.metrics import upstream
from ashboard.models import PricePoint
from ashboard.series import coalesce_series
from ashboard.sources.totals import (
    MARKET_INDEXES,
    sh_sz_bars,
)

log = logging.getLogger(__name__)


@upstream("tdx")
def historical_offset(client: TdxClient, day: date) -> int | None:
    daily = cast(
        KlineSeries,
        client.bars.get(
            SHANGHAI_INDEX, kind="index", period="day", count=REVIEW_LOOKBACK
        ),
    )
    dates = [bar.time.date() for bar in daily.bars]
    if day not in dates:
        return None
    # The most recent trading day may still be incomplete.
    return max(0, sum(stamp > day for stamp in dates) - 1) * MAINLAND_MINUTES


def session_price_bars(
    bars: Iterable[KlineBar], day: date, symbol: str
) -> Iterator[KlineBar]:
    for bar in bars:
        if bar.time.date() != day:
            continue
        if not isfinite(bar.close) or bar.close <= 0:
            log.warning("eltdx %s %s invalid close=%s", symbol, bar.time, bar.close)
            continue
        yield bar


def normalized_bars(bars: Iterable[KlineBar]) -> list[KlineBar]:
    def valid() -> Iterator[KlineBar]:
        for bar in bars:
            stamp = mainland_bar_time(bar.time)
            if stamp is not None:
                yield bar if stamp == bar.time else replace(bar, time=stamp)

    return coalesce_series(valid(), key=lambda bar: bar.time)


def minute_price_point(
    bar: KlineBar, symbol: str, *, amount: float | None = None
) -> PricePoint:
    if amount is not None and (not isfinite(amount) or amount < 0):
        log.warning("eltdx %s %s invalid amount=%s", symbol, bar.time, amount)
        amount = None
    label = bar.time.strftime("%H:%M")
    point = PricePoint(time=label, price=bar.close, amount=amount)
    if isfinite(bar.high) and bar.high >= bar.close:
        point.high = bar.high
    if isfinite(bar.low) and 0 < bar.low <= bar.close:
        point.low = bar.low
    # TDX labels each minute by its end. Only the 09:31 bar contains the day's open.
    if label == FIRST_BAR and isfinite(bar.open) and bar.open > 0:
        point.opening_price = bar.open
    return point


def read_market_bars(
    client: TdxClient, count: int, *, target: date | None = None
) -> list[KlineBar]:
    series = cast(
        dict[str, KlineSeries],
        client.bars.get(
            list(MARKET_INDEXES),
            period="1min",
            kind="index",
            count=count,
        ),
    )
    if any(symbol not in series for symbol in MARKET_INDEXES):
        log.warning(
            "eltdx missing market bars for %s",
            sorted(set(MARKET_INDEXES) - series.keys()),
        )
        return []
    boards = [normalized_bars(series[symbol].bars) for symbol in MARKET_INDEXES]
    if target is None:
        return sh_sz_bars(*boards)
    sessions = [[bar for bar in rows if bar.time.date() == target] for rows in boards]
    result = sh_sz_bars(*sessions)
    return result if len(result) == MAINLAND_MINUTES else []


class MinuteBars:
    def __init__(self) -> None:
        self._bars: dict[str | None, list[KlineBar]] = {}

    def read(
        self, client: TdxClient, symbol: str | None = None, *, count: int
    ) -> list[KlineBar]:
        previous = self._bars.get(symbol, [])
        requested = count
        if previous:
            last = previous[-1].time
            requested = minute_bar_count(last, datetime.now(last.tzinfo), count)
        if symbol is None:
            fresh = read_market_bars(client, requested)
        else:
            fresh = normalized_bars(
                cast(
                    KlineSeries,
                    client.bars.get(
                        symbol, period="1min", kind="index", count=requested
                    ),
                ).bars
            )
        if not fresh:
            return previous
        bars = coalesce_series(previous, fresh, key=lambda bar: bar.time)[-count:]
        self._bars[symbol] = bars
        return bars
