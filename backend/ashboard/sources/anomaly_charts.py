import asyncio
from datetime import date, datetime, time
from time import monotonic
from typing import cast

from eltdx.models.kline import KlineSeries

from ashboard.models import PricePoint
from ashboard.schedule import SHANGHAI
from ashboard.sources.clients import one_off_client, request
from ashboard.sources.minute_bars import (
    minute_bar_count,
    minute_price_point,
    session_price_bars,
)


class AnomalyCharts:
    def __init__(self) -> None:
        self._session: date | None = None
        self._cache: dict[str, tuple[float, list[PricePoint]]] = {}
        self._pending: dict[
            tuple[date, str], asyncio.Task[list[PricePoint] | None]
        ] = {}

    async def read(self, trade_date: date, symbol: str) -> list[PricePoint] | None:
        if self._session != trade_date:
            self._cache.clear()
            self._session = trade_date
        now = datetime.now(SHANGHAI)
        cached = self._cache.get(symbol)
        if cached and (
            (trade_date < now.date() and cached[1]) or monotonic() - cached[0] < 30
        ):
            return cached[1]

        key = trade_date, symbol
        pending = self._pending.get(key)
        if pending is None:
            pending = asyncio.create_task(
                self._load(trade_date, symbol, cached[1] if cached else [])
            )
            self._pending[key] = pending
        # One HTTP request can end while others still need this read.
        return await asyncio.shield(pending)

    async def _load(
        self, trade_date: date, symbol: str, previous: list[PricePoint]
    ) -> list[PricePoint] | None:
        try:
            points = {point.time: point for point in previous}
            count = 240
            if points:
                last = datetime.combine(
                    trade_date, time.fromisoformat(previous[-1].time), SHANGHAI
                )
                count = minute_bar_count(last, datetime.now(SHANGHAI), count)
            series = await asyncio.to_thread(self._read_bars, symbol, count)
            if series is None:
                return None
            for bar in session_price_bars(series.bars, trade_date):
                point = minute_price_point(bar)
                points[point.time] = point
            result = [points[label] for label in sorted(points)]
            if self._session == trade_date:
                cache = self._cache
                if len(cache) >= 300 and symbol not in cache:
                    cache.pop(next(iter(cache)))
                cache[symbol] = monotonic(), result
            return result
        finally:
            self._pending.pop((trade_date, symbol))

    @staticmethod
    def _read_bars(symbol: str, count: int) -> KlineSeries | None:
        with one_off_client(pool_size=1) as client:
            return request(
                "anomaly minute bars",
                lambda: cast(
                    KlineSeries, client.bars.get(symbol, period="1min", count=count)
                ),
            )
