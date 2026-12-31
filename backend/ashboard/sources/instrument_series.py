import asyncio
from dataclasses import dataclass
from datetime import date, datetime, time
from pathlib import Path
from time import monotonic
from typing import cast

from eltdx.models.kline import KlineSeries
from pydantic import TypeAdapter

from ashboard.cache_utils import HistoryFiles, LruCache
from ashboard.calendar import (
    MAINLAND,
    MAINLAND_MINUTES,
    MAINLAND_PRICE_POINTS,
    MINUTE_REVISION_BARS,
    SETTLEMENT_DELAY,
    SHANGHAI,
    minute_bar_count,
)
from ashboard.instruments import DOMESTIC_INDEXES
from ashboard.metrics import cache_lookup, series_work, upstream, upstream_op
from ashboard.models import MinutePricePoint, VolumeCandle
from ashboard.series import coalesce_series, merge_minutes
from ashboard.sources.clients import MarketPools, request
from ashboard.sources.minute_bars import (
    historical_offset,
    minute_price_points,
    normalized_bars,
    session_price_bars,
)

DAILY_COUNT = 120 + 23  # The first displayed session needs 23 earlier closes for BBI.
DAILY_REVISION_BARS = 2

STOCK_CACHE_SIZE = 1_000
STOCK_MINUTE_TTL = 3  # Seconds.
STOCK_DAILY_INTERVAL = 30

type MinuteKey = tuple[str, date]
type MinuteFiles = HistoryFiles[MinuteKey, list[MinutePricePoint]]
_minute_codec = TypeAdapter(list[MinutePricePoint])


@dataclass(frozen=True, slots=True)
class _MinuteCache:
    """按标的保留一份完整曲线，避免为全天访问过的每个点常驻一个模型。"""

    day: date
    updated: float
    count: int
    payload: bytes
    settled: bool

    def fresh(self, day: date) -> bool:
        if self.day != day:
            return False
        return self.settled or monotonic() - self.updated < STOCK_MINUTE_TTL

    def points(self) -> list[MinutePricePoint]:
        # 若还原成本高，先试只解码尾部，再对比dataclass(slots=True)、NamedTuple 和 struct。
        with series_work("decode", "price", self.count):
            return _minute_codec.validate_json(self.payload)


class InstrumentSeries:
    def __init__(self, symbol: str, pools: MarketPools, files: MinuteFiles) -> None:
        self._files = files
        self.symbol = symbol
        self.pools = pools
        self._minutes: _MinuteCache | None = None
        self._minute_reads: dict[date, asyncio.Task[list[MinutePricePoint] | None]] = {}
        self._candles: list[VolumeCandle] = []
        self._daily_at: datetime | None = None
        self._daily_read: asyncio.Task[list[VolumeCandle] | None] | None = None

    async def minutes(self, day: date) -> list[MinutePricePoint] | None:
        """共享近期分时读取并刷新末尾分钟。回看更早交易日用 historical_minutes。"""
        cached = self._minutes
        if cached and cached.fresh(day):
            cache_lookup("stock_minutes", "memory")
            return cached.points()
        if day not in self._minute_reads:
            self._minute_reads[day] = asyncio.create_task(self._load_minutes(day))
        else:
            cache_lookup("stock_minutes", "wait")
        # One HTTP request can end while others still need this read.
        return await asyncio.shield(self._minute_reads[day])

    async def _load_minutes(self, day: date) -> list[MinutePricePoint] | None:
        try:
            now = datetime.now(SHANGHAI)
            settled = (
                now
                >= datetime.combine(day, MAINLAND.close, SHANGHAI) + SETTLEMENT_DELAY
            )
            key = (self.symbol, day)
            cached = self._minutes
            previous = cached.points() if cached and cached.day == day else []
            if settled and not previous:
                saved = await asyncio.to_thread(self._files.read, key)
                if saved is not None:
                    cache_lookup("stock_minutes", "disk")
                    self._remember(day, saved, True)
                    return saved

            count = self._minute_count(day, now, previous, settled)
            with upstream_op("stock_minutes"):
                series = await asyncio.to_thread(self._read_bars, "1min", count)
            if series is None:
                return None
            bars = session_price_bars(normalized_bars(series.bars), day, self.symbol)
            fresh = minute_price_points(bars, self.symbol, MinutePricePoint)
            points = merge_minutes(previous, fresh)
            complete = (
                settled
                and bool(fresh)
                and fresh[-1].time == MAINLAND.close.strftime("%H:%M")
                and len(points) == MAINLAND_PRICE_POINTS
            )
            if complete and day == now.date():
                await asyncio.to_thread(self._files.store, key, points)
            self._remember(day, points, complete)
            return points
        finally:
            self._minute_reads.pop(day)

    @staticmethod
    def _minute_count(
        day: date, now: datetime, previous: list[MinutePricePoint], settled: bool
    ) -> int:
        """首读只覆盖已交易分钟和修订窗口，结算后整日回读以修复中间缺口。"""
        if previous and (not settled or len(previous) == MAINLAND_PRICE_POINTS):
            cache_lookup("stock_minutes", "refresh")
            last = datetime.combine(
                day, time.fromisoformat(previous[-1].time), SHANGHAI
            )
            return minute_bar_count(last, now, MAINLAND_MINUTES)
        cache_lookup("stock_minutes", "load")
        return min(
            MAINLAND_MINUTES, MAINLAND.completed_count(day, now) + MINUTE_REVISION_BARS
        )

    def _remember(
        self, day: date, points: list[MinutePricePoint], settled: bool
    ) -> None:
        updated = monotonic()
        with series_work("encode", "price", len(points)):
            payload = _minute_codec.dump_json(points)
        self._minutes = _MinuteCache(day, updated, len(points), payload, settled)

    @upstream_op("stock_minutes")
    def historical_minutes(self, day: date) -> list[MinutePricePoint]:
        """在工作线程按交易日偏移回读分时，超出日线回溯范围时返回空列表。"""
        if (saved := self._files.read((self.symbol, day))) is not None:
            cache_lookup("stock_minutes", "disk")
            return saved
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
            count = DAILY_REVISION_BARS if same_day else DAILY_COUNT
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
    def __init__(self, pools: MarketPools, directory: Path) -> None:
        # One file per symbol, with the date inside the key to reject stale sessions.
        self._files = HistoryFiles[MinuteKey, list[MinutePricePoint]](
            lambda key: directory / f"{key[0]}.json.gz",
            TypeAdapter(tuple[MinuteKey, list[MinutePricePoint]]),
            lambda _, points: len(points) == MAINLAND_PRICE_POINTS,
        )
        self._pools = pools
        self._entries = LruCache[str, InstrumentSeries](STOCK_CACHE_SIZE)
        self._date: date | None = None

    def minute_entries(self) -> int:
        """统计已加载分时的标的，包含成功读取的空序列。"""
        return sum(row._minutes is not None for row in self._entries.values())

    def minute_points(self) -> int:
        """统计当前池持有的分时点数，不遍历点本身。"""
        return sum(row._minutes.count for row in self._entries.values() if row._minutes)

    def minute_bytes(self) -> int:
        """只统计分时缓存的 JSON 字节数，不含键和容器开销。"""
        return sum(
            len(row._minutes.payload) for row in self._entries.values() if row._minutes
        )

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
        if (entry := self._entries.get(symbol)) is None:
            entry = InstrumentSeries(symbol, self._pools, self._files)
            self._entries.put(symbol, entry)
        return entry
