from collections.abc import Iterable, Iterator
from datetime import date, datetime
from math import isfinite
from typing import cast

from eltdx import TdxClient
from eltdx.models.kline import KlineBar, KlineSeries

from ashboard.models import PricePoint
from ashboard.schedule import MAINLAND, TradingSession
from ashboard.sources.totals import (
    MARKET_INDEXES,
    sh_sz_bars,
)


def session_price_bars(bars: Iterable[KlineBar], day: date) -> Iterator[KlineBar]:
    for bar in bars:
        if bar.time.date() == day and isfinite(bar.close) and bar.close > 0:
            yield bar


def minute_label(minutes: int) -> str:
    return f"{minutes // 60:02}:{minutes % 60:02}"


def minute_price_point(bar: KlineBar, *, amount: float | None = None) -> PricePoint:
    label = bar.time.strftime("%H:%M")
    # TDX can stamp the last morning bar 13:00. Minutes and MAC end it at 11:30.
    if label == "13:00":
        label = "11:30"
    point = PricePoint(time=label, price=bar.close, amount=amount)
    if isfinite(bar.high) and bar.high >= bar.close:
        point.high = bar.high
    if isfinite(bar.low) and 0 < bar.low <= bar.close:
        point.low = bar.low
    # TDX labels each minute by its end. Only the 09:31 bar contains the day's open.
    if label == "09:31" and isfinite(bar.open) and bar.open > 0:
        point.opening_price = bar.open
    return point


def minute_bar_count(
    last: datetime,
    now: datetime,
    limit: int,
    sessions: tuple[TradingSession, ...] = MAINLAND.continuous,
) -> int:
    if last.date() != now.date():
        return limit
    elapsed = sum(
        max(
            0,
            (
                min(now, datetime.combine(now.date(), session.end, now.tzinfo))
                - max(last, datetime.combine(now.date(), session.start, now.tzinfo))
            ).total_seconds(),
        )
        for session in sessions
    )
    # Include the latest cached bar because it can still change.
    return min(limit, max(2, int(elapsed // 60) + 2))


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
        return []
    boards = [series[symbol].bars for symbol in MARKET_INDEXES]
    if target is None:
        return sh_sz_bars(*boards)
    sessions = [[bar for bar in rows if bar.time.date() == target] for rows in boards]
    result = sh_sz_bars(*sessions)
    return result if len(result) == 240 else []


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
            fresh = cast(
                KlineSeries,
                client.bars.get(symbol, period="1min", kind="index", count=requested),
            ).bars
        if not fresh:
            return previous
        merged = {bar.time: bar for bar in previous}
        merged.update((bar.time, bar) for bar in fresh)
        bars = sorted(merged.values(), key=lambda bar: bar.time)[-count:]
        self._bars[symbol] = bars
        return bars
