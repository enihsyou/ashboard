from collections.abc import Iterable, Iterator
from datetime import date, datetime, time
from math import isfinite
from typing import cast

from eltdx import TdxClient
from eltdx.models.kline import KlineBar, KlineSeries

from ashboard.models import PricePoint
from ashboard.schedule import MAINLAND


def session_price_bars(bars: Iterable[KlineBar], day: date) -> Iterator[KlineBar]:
    for bar in bars:
        if bar.time.date() == day and isfinite(bar.close) and bar.close > 0:
            yield bar


def minute_price_point(bar: KlineBar, *, amount: float | None = None) -> PricePoint:
    label = bar.time.strftime("%H:%M")
    point = PricePoint(time=label, price=bar.close, amount=amount)
    # TDX labels each minute by its end. Only the 09:31 bar contains the day's open.
    if label == "09:31" and isfinite(bar.open) and bar.open > 0:
        point.opening_price = bar.open
    return point


def minute_bar_count(
    last: datetime,
    now: datetime,
    limit: int,
    sessions: tuple[tuple[time, time], ...] = MAINLAND[1:],
) -> int:
    if last.date() != now.date():
        return limit
    elapsed = sum(
        max(
            0,
            (
                min(now, datetime.combine(now.date(), end, now.tzinfo))
                - max(last, datetime.combine(now.date(), start, now.tzinfo))
            ).total_seconds(),
        )
        for start, end in sessions
    )
    # Include the latest cached bar because it can still change.
    return min(limit, max(2, int(elapsed // 60) + 2))


class MinuteBars:
    def __init__(self) -> None:
        self._bars: dict[str, list[KlineBar]] = {}

    def read(self, client: TdxClient, symbol: str, *, count: int) -> list[KlineBar]:
        previous = self._bars.get(symbol, [])
        requested = count
        if previous:
            last = previous[-1].time
            requested = minute_bar_count(last, datetime.now(last.tzinfo), count)
        series = cast(
            KlineSeries,
            client.bars.get(symbol, period="1min", kind="index", count=requested),
        )
        if not series.bars:
            return previous
        merged = {bar.time: bar for bar in previous}
        merged.update((bar.time, bar) for bar in series.bars)
        bars = sorted(merged.values(), key=lambda bar: bar.time)[-count:]
        self._bars[symbol] = bars
        return bars
