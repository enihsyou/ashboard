import asyncio
import logging
from collections.abc import Callable, Generator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from pathlib import Path
from time import monotonic

from ashboard.cache import SnapshotCache
from ashboard.calendar import SHANGHAI
from ashboard.constants import LIMIT_RETRY, SNAPSHOT_INTERVAL
from ashboard.history import DaySeriesLog
from ashboard.incremental import IncrementalEngine
from ashboard.intraday import SeriesStore
from ashboard.limits import LimitHistory
from ashboard.models import (
    Anomaly,
    LimitWave,
    MarketPatch,
    MarketState,
    Observation,
    UpDownCount,
)
from ashboard.scheduler import CollectorScheduler, MarketSource

log = logging.getLogger(__name__)
_UNSET = sentinel("_UNSET")


@dataclass(slots=True, eq=False)
class MarketStream:
    _service: MarketService
    _revision: int
    _alerts: list[Anomaly] = field(default_factory=list)
    _waves: list[LimitWave] = field(default_factory=list)
    _day: date | None | _UNSET = _UNSET
    _patch: MarketPatch | None = None

    def enqueue(self, update: Observation, *, rollover: bool) -> None:
        if rollover:
            self._alerts.clear()
            self._waves.clear()
        self._alerts.extend(update.alerts)
        self._waves.extend(update.waves)

    def drain(
        self,
    ) -> tuple[MarketState | MarketPatch | None, list[Anomaly], list[LimitWave]]:
        """取走待发变更和事件，首次或换日返回完整快照，之后配合 wait 读取增量。"""
        change: MarketState | MarketPatch | None
        snapshot = self._service.snapshot
        if snapshot.trade_date != self._day:
            self._day = snapshot.trade_date
            change = snapshot
        else:
            change = self._patch or None
        self._patch = None
        alerts, self._alerts = self._alerts, []
        waves, self._waves = self._waves, []
        return change, alerts, waves

    async def wait(self) -> None:
        """等待新版本并暂存补丁，下次等待前用 drain 取走。"""
        self._revision, self._patch = await self._service.after(self._revision)


class MarketService:
    def __init__(
        self,
        source: MarketSource,
        source_name: str,
        cache_dir: Path | None = None,
        *,
        archive: DaySeriesLog | None = None,
        preconnect: Callable[[str], None] | None = None,
        read_limits: Callable[[], dict[str, UpDownCount]] | None = None,
        on_idle: Callable[[], None] | None = None,
    ) -> None:
        self.archive = archive or DaySeriesLog(None)
        self._cache = SnapshotCache(cache_dir) if cache_dir else None
        restored = self._cache.load(source_name) if self._cache else None
        state = restored or MarketState(
            source=source_name, generated_at=datetime.now(UTC)
        )
        self.series = SeriesStore()
        days = {meta.trade_date for meta in state.charts.values() if meta.trade_date}
        saved = {day: self.archive.read(day) for day in days}
        for key, meta in state.charts.items():
            if meta.trade_date and (rows := saved[meta.trade_date].get(key)):
                self.series.put(rows)
            else:
                meta.state = "loading"
        self.engine = IncrementalEngine(state, self.series)
        self._streams: set[MarketStream] = set()
        self._read_limits = read_limits
        self._limits = LimitHistory(self.snapshot.trade_date, self.series.breadth)
        self._limit_task: asyncio.Task[None] | None = None
        self.updated = asyncio.Condition()

        self.scheduler = CollectorScheduler(source, self._publish, preconnect, on_idle)

        self._cache_lock = asyncio.Lock()
        self._stored_revision = 0
        self._session_confirmed = False
        self._cache_written_at: float | None = None

    @property
    def snapshot(self) -> MarketState:
        return self.engine.state

    @property
    def revision(self) -> int:
        return self.engine.revision

    async def warmup(self) -> None:
        await self.scheduler.warmup()
        await self.flush_cache()

    async def close(self) -> None:
        await self.flush_cache()
        await self.scheduler.close()
        if self._limit_task:
            await self._limit_task
        await self.flush_cache()

    async def flush_cache(self) -> None:
        """交易日确认后串行保存有变化的快照，已写入的版本直接跳过。"""
        if self._cache is None or not self._session_confirmed:
            return
        # Publishing replaces the snapshot. A disk write can safely finish on the
        # captured version while other collectors publish the next one.
        async with self._cache_lock:
            revision = self.revision
            if revision == self._stored_revision:
                return
            try:
                await asyncio.to_thread(self._cache.store, self.snapshot)
            except OSError:
                log.exception("Could not persist market snapshot")
            else:
                self._stored_revision = revision
                self._cache_written_at = monotonic()

    def _update_limits(self, update: Observation, now: datetime) -> None:
        if update.trade_date and update.trade_date != self._limits.day:
            self._limits = LimitHistory(update.trade_date, [])
        history = self._limits
        points = self.series.breadth if self.snapshot.trade_date == history.day else []
        if not history.apply(update, points, now):
            return
        if self._limit_task and not self._limit_task.done():
            return
        if (started := monotonic()) >= history.retry_at:
            history.retry_at = started + LIMIT_RETRY
            self._limit_task = asyncio.create_task(self._fill_limits(history))

    async def _fill_limits(self, history: LimitHistory) -> None:
        assert self._read_limits is not None
        try:
            rows = await asyncio.to_thread(self._read_limits)
        except Exception:
            log.exception("Limit history unavailable")
            return
        if history is not self._limits or not rows:
            return
        # Live samples may have arrived while the upstream request was in flight.
        for minute, limits in rows.items():
            history.values.setdefault(minute, limits)
        points = [p.model_copy() for p in self.series.breadth]
        await self._publish(Observation(breadth_points=points))

    async def _publish(self, update: Observation) -> None:
        async with self.updated:
            # A restored auction snapshot can be newer than the latest minute bars.
            if self.engine.is_stale(update.trade_date):
                return
            now = datetime.now(UTC)
            if self._read_limits:
                self._update_limits(update, now.astimezone(SHANGHAI))
            self._session_confirmed |= update.trade_date is not None
            revision = self.revision
            day = self.snapshot.trade_date
            changed = self.engine.apply(update, now)
            if revision == self.revision:
                return
            rollover = day != self.snapshot.trade_date
            for stream in self._streams:
                stream.enqueue(update, rollover=rollover)
            self.updated.notify_all()
        if changed and self.archive.directory:
            await asyncio.to_thread(self.archive.append, changed)
        if self._cache_due():
            await self.flush_cache()

    def _cache_due(self) -> bool:
        return not self._cache_lock.locked() and (
            self._cache_written_at is None
            or monotonic() - self._cache_written_at >= SNAPSHOT_INTERVAL
        )

    @contextmanager
    def subscribe(self) -> Generator[MarketStream]:
        """为单个订阅者暂存事件。采集器的启停由 scheduler.subscribe 单独管理。"""
        stream = MarketStream(self, self.revision)
        self._streams.add(stream)
        try:
            yield stream
        finally:
            self._streams.remove(stream)

    async def after(self, revision: int) -> tuple[int, MarketPatch]:
        """等待版本前进，返回最新版本号和自指定版本以来的合并补丁。"""
        async with self.updated:
            await self.updated.wait_for(lambda: self.revision > revision)
            return self.revision, self.engine.since(revision)
