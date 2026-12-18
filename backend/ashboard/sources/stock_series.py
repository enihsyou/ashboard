import asyncio
from datetime import date, datetime, time
from time import monotonic
from typing import cast

from eltdx.models.kline import KlineSeries

from ashboard.models import PricePoint, StockCandle
from ashboard.schedule import SHANGHAI
from ashboard.sources.clients import MarketPools, request
from ashboard.sources.minute_bars import (
    minute_bar_count,
    minute_price_point,
    session_price_bars,
)
from ashboard.sources.quotes import INDEXES

# The first of 120 displayed sessions needs 23 earlier closes for BBI.
DAILY_COUNT = 120 + 23


class StockSeries:
    def __init__(self, symbol: str, pools: MarketPools) -> None:
        self.symbol = symbol
        self.pools = pools
        self._day: date | None = None
        self._points: list[PricePoint] = []
        self._updated = 0.0
        self._minute_reads: dict[date, asyncio.Task[list[PricePoint] | None]] = {}
        self._candles: list[StockCandle] = []
        self._daily_at: datetime | None = None
        self._daily_read: asyncio.Task[list[StockCandle] | None] | None = None

    async def minutes(self, day: date) -> list[PricePoint] | None:
        if self._day == day and (
            (day < datetime.now(SHANGHAI).date() and self._points)
            or monotonic() - self._updated < 3
        ):
            return self._points
        if day not in self._minute_reads:
            self._minute_reads[day] = asyncio.create_task(self._load_minutes(day))
        # One HTTP request can end while others still need this read.
        return await asyncio.shield(self._minute_reads[day])

    async def _load_minutes(self, day: date) -> list[PricePoint] | None:
        try:
            previous = self._points if self._day == day else []
            count = 240
            if previous:
                last = datetime.combine(
                    day, time.fromisoformat(previous[-1].time), SHANGHAI
                )
                count = minute_bar_count(last, datetime.now(SHANGHAI), count)
            series = await asyncio.to_thread(self._read_bars, "1min", count)
            if series is None:
                return None
            points = {point.time: point for point in previous}
            for bar in session_price_bars(series.bars, day):
                point = minute_price_point(bar)
                points[point.time] = point
            self._points = [points[label] for label in sorted(points)]
            self._day, self._updated = day, monotonic()
            return self._points
        finally:
            self._minute_reads.pop(day)

    async def candles(self) -> list[StockCandle] | None:
        now = datetime.now(SHANGHAI)
        if (
            self._daily_at
            and int(self._daily_at.timestamp()) // 30 == int(now.timestamp()) // 30
        ):
            return self._candles
        if self._daily_read is None:
            self._daily_read = asyncio.create_task(self._load_daily(now))
        return await asyncio.shield(self._daily_read)

    async def _load_daily(self, now: datetime) -> list[StockCandle] | None:
        try:
            # Reload the full window across dates. During a session only the tail changes.
            same_day = self._daily_at and self._daily_at.date() == now.date()
            count = 2 if same_day else DAILY_COUNT
            series = await asyncio.to_thread(self._read_bars, "day", count)
            if series is None:
                return None
            if not series.bars:
                return []
            rows = {row.date: row for row in self._candles} if same_day else {}
            for bar in series.bars:
                day = bar.time.date()
                rows[day] = StockCandle(
                    date=day,
                    open=bar.open,
                    high=bar.high,
                    low=bar.low,
                    close=bar.close,
                    volume_lots=bar.volume_lots,
                    amount=bar.amount,
                )
            self._candles = list(rows.values())[-DAILY_COUNT:]
            self._daily_at = now
            return self._candles
        finally:
            self._daily_read = None

    def _read_bars(self, period: str, count: int) -> KlineSeries | None:
        with self.pools.tdx.borrow() as client:
            return request(
                f"stock {period} bars",
                lambda: cast(
                    KlineSeries,
                    client.bars.get(
                        self.symbol, period=period, count=count, kind="index"
                    )
                    if self.symbol in INDEXES
                    else client.bars.get(self.symbol, period=period, count=count),
                ),
            )


class StockSeriesPool:
    def __init__(self, pools: MarketPools) -> None:
        self._pools = pools
        self._entries: dict[str, StockSeries] = {}
        self._date: date | None = None

    def get(self, symbol: str) -> StockSeries:
        today = datetime.now(SHANGHAI).date()
        if self._date != today:
            self._entries.clear()
            self._date = today
        if symbol not in self._entries:
            if len(self._entries) >= 5000:
                self._entries.pop(next(iter(self._entries)))
            self._entries[symbol] = StockSeries(symbol, self._pools)
        return self._entries[symbol]
