import asyncio
from datetime import date, datetime, time
from time import monotonic
from typing import cast

from eltdx.models.kline import KlineSeries

from ashboard.calendar import MAINLAND_MINUTES, SHANGHAI, minute_bar_count
from ashboard.constants import (
    DAILY_COUNT,
    REVISION_BARS,
    STOCK_DAILY_INTERVAL,
    STOCK_MINUTE_TTL,
)
from ashboard.instruments import DOMESTIC_INDEXES
from ashboard.metrics import cache_lookup, upstream, upstream_op
from ashboard.models import MinutePricePoint, VolumeCandle
from ashboard.series import coalesce_series, merge_minutes
from ashboard.sources.clients import MarketPools, request
from ashboard.sources.minute_bars import (
    historical_offset,
    minute_price_points,
    normalized_bars,
    session_price_bars,
)


class InstrumentSeries:
    def __init__(self, symbol: str, pools: MarketPools) -> None:
        self.symbol = symbol
        self.pools = pools
        self._day: date | None = None
        self._points: list[MinutePricePoint] = []
        self._updated = 0.0
        self._minute_reads: dict[date, asyncio.Task[list[MinutePricePoint] | None]] = {}
        self._candles: list[VolumeCandle] = []
        self._daily_at: datetime | None = None
        self._daily_read: asyncio.Task[list[VolumeCandle] | None] | None = None

    async def minutes(self, day: date) -> list[MinutePricePoint] | None:
        """共享近期分时读取并刷新末尾分钟。回看更早交易日用 historical_minutes。"""
        if self._day == day and (
            (day < datetime.now(SHANGHAI).date() and self._points)
            or monotonic() - self._updated < STOCK_MINUTE_TTL
        ):
            cache_lookup("stock_minutes", "memory")
            return self._points
        if day not in self._minute_reads:
            self._minute_reads[day] = asyncio.create_task(self._load_minutes(day))
        else:
            cache_lookup("stock_minutes", "wait")
        # One HTTP request can end while others still need this read.
        return await asyncio.shield(self._minute_reads[day])

    async def _load_minutes(self, day: date) -> list[MinutePricePoint] | None:
        try:
            previous = self._points if self._day == day else []
            cache_lookup("stock_minutes", "refresh" if previous else "load")
            count = MAINLAND_MINUTES
            if previous:
                last = datetime.combine(
                    day, time.fromisoformat(previous[-1].time), SHANGHAI
                )
                count = minute_bar_count(last, datetime.now(SHANGHAI), count)
            with upstream_op("stock_minutes"):
                series = await asyncio.to_thread(self._read_bars, "1min", count)
            if series is None:
                return None
            bars = session_price_bars(normalized_bars(series.bars), day, self.symbol)
            fresh = minute_price_points(bars, self.symbol, MinutePricePoint)
            self._points = merge_minutes(previous, fresh)
            self._day, self._updated = day, monotonic()
            return self._points
        finally:
            self._minute_reads.pop(day)

    @upstream_op("stock_minutes")
    def historical_minutes(self, day: date) -> list[MinutePricePoint]:
        """在工作线程按交易日偏移回读分时，超出日线回溯范围时返回空列表。"""
        with self.pools.tdx.borrow() as client:
            offset = historical_offset(client, day)
            if offset is None:
                return []
            with upstream("tdx"):
                bars = cast(
                    KlineSeries,
                    client.bars.get(
                        self.symbol,
                        period="1min",
                        start=offset,
                        count=2 * MAINLAND_MINUTES,
                    ),
                ).bars
        session = session_price_bars(normalized_bars(bars), day, self.symbol)
        return minute_price_points(session, self.symbol, MinutePricePoint)

    async def candles(self) -> list[VolumeCandle] | None:
        """共享日线读取，同日只刷新末尾，跨日重载整个窗口。"""
        now = datetime.now(SHANGHAI)
        if (
            self._daily_at
            and int(self._daily_at.timestamp()) // STOCK_DAILY_INTERVAL
            == int(now.timestamp()) // STOCK_DAILY_INTERVAL
        ):
            cache_lookup("stock_candles", "memory")
            return self._candles
        if self._daily_read is None:
            self._daily_read = asyncio.create_task(self._load_daily(now))
        else:
            cache_lookup("stock_candles", "wait")
        return await asyncio.shield(self._daily_read)

    async def _load_daily(self, now: datetime) -> list[VolumeCandle] | None:
        try:
            # Reload the full window across dates. During a session only the tail changes.
            same_day = self._daily_at and self._daily_at.date() == now.date()
            cache_lookup("stock_candles", "refresh" if same_day else "load")
            count = REVISION_BARS if same_day else DAILY_COUNT
            with upstream_op("stock_candles"):
                series = await asyncio.to_thread(self._read_bars, "day", count)
            if series is None:
                return None
            if not series.bars:
                return []
            fresh = (
                VolumeCandle(
                    date=bar.time.date(),
                    open=bar.open,
                    high=bar.high,
                    low=bar.low,
                    close=bar.close,
                    # eltdx omits lots only for intraday index bars.
                    volume_lots=cast(float, bar.volume_lots),
                    amount=bar.amount,
                )
                for bar in series.bars
            )
            self._candles = coalesce_series(
                self._candles if same_day else [], fresh, key=lambda row: row.date
            )[-DAILY_COUNT:]
            self._daily_at = now
            return self._candles
        finally:
            self._daily_read = None

    def _read_bars(self, period: str, count: int) -> KlineSeries | None:
        with self.pools.tdx.borrow() as client:
            return request(
                f"{self.symbol} {period} bars",
                lambda: cast(
                    KlineSeries,
                    client.bars.get(
                        self.symbol, period=period, count=count, kind="index"
                    )
                    if self.symbol in DOMESTIC_INDEXES
                    else client.bars.get(self.symbol, period=period, count=count),
                ),
                source="tdx",
            )


class InstrumentSeriesPool:
    def __init__(self, pools: MarketPools) -> None:
        self._pools = pools
        self._entries: dict[str, InstrumentSeries] = {}
        self._date: date | None = None

    def minute_entries(self) -> int:
        """统计已加载分时的标的，包含成功读取的空序列。"""
        return sum(row._day is not None for row in self._entries.values())

    def minute_points(self) -> int:
        """统计当前池持有的分时点数，不遍历点本身。"""
        return sum(len(row._points) for row in self._entries.values())

    def candle_entries(self) -> int:
        """统计已加载日 K 的标的。"""
        return sum(bool(row._candles) for row in self._entries.values())

    def candle_points(self) -> int:
        """统计当前池持有的日 K 根数。"""
        return sum(len(row._candles) for row in self._entries.values())

    def clear(self) -> None:
        """释放所有标的的分时和日 K，已开始的请求仍可使用原条目。"""
        self._entries.clear()

    def get(self, symbol: str) -> InstrumentSeries:
        """按标的共享分时和日线缓存，北京时间跨日后首次访问清空旧条目。"""
        today = datetime.now(SHANGHAI).date()
        if self._date != today:
            self.clear()
            self._date = today
        if symbol not in self._entries:
            self._entries[symbol] = InstrumentSeries(symbol, self._pools)
        return self._entries[symbol]
