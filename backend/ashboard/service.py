import asyncio
import logging
from collections.abc import AsyncGenerator, Callable, Generator
from contextlib import aclosing, contextmanager, suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from time import monotonic
from typing import Protocol

from pydantic import MISSING

from ashboard.cache import SnapshotCache
from ashboard.calendar import (
    MAINLAND_FEEDS,
    SATURDAY,
    SHANGHAI,
    continuous_open,
    market_schedule,
)
from ashboard.constants import (
    CLOSED_RETRIES,
    LIMIT_RETRY,
    MIN_POLL_DELAY,
    PREWARM,
    SNAPSHOT_INTERVAL,
)
from ashboard.history import HistoryArchive
from ashboard.increments import LatestChanges
from ashboard.instruments import NIKKEI
from ashboard.limits import LimitHistory
from ashboard.models import BreadthPoint, MarketSnapshot, MarketUpdate
from ashboard.snapshot import merge_update

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Collector:
    interval: float
    read: Callable[[], MarketUpdate | None]
    stream: (
        Callable[[asyncio.Event, float], AsyncGenerator[MarketUpdate | None, None]]
        | None
    ) = None


class MarketSource(Protocol):
    def collectors(self) -> dict[str, Collector]: ...

    def release_client(self, name: str) -> None: ...


async def _wait_for_stop(stop: asyncio.Event, delay: float) -> None:
    if delay > 0:
        with suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=delay)


class _CollectionSchedule:
    def __init__(self, name: str, interval: float) -> None:
        self.name = name
        self.interval = interval
        self.closed_retries = 0

    def window(self, now: datetime, streaming: bool) -> tuple[bool, bool, float]:
        active, boundary = market_schedule(self.name, now, prewarm=True)
        if self.name not in MAINLAND_FEEDS or now.weekday() >= SATURDAY:
            return active, False, boundary
        opening = continuous_open(now)
        warming = opening - PREWARM <= now < opening
        if streaming and active and now < opening - PREWARM:
            boundary = (opening - PREWARM - now).total_seconds()
        if warming and streaming:
            # Keep a prewarmed subscription across the bell until the session ends.
            _, duration = market_schedule(self.name, opening)
            boundary = (opening - now).total_seconds() + duration
        return active, warming, boundary

    def delay(self, elapsed: float, until_boundary: float, failed: bool) -> float:
        if elapsed >= until_boundary:
            return 0
        now = datetime.now(SHANGHAI)
        active, boundary = market_schedule(self.name, now, prewarm=True)
        interval_delay = min(
            max(MIN_POLL_DELAY, self.interval - elapsed),
            boundary,
            until_boundary - elapsed,
        )
        if active or not failed:
            self.closed_retries = 0
            if not active:
                return boundary
        elif self.closed_retries < CLOSED_RETRIES and self.name in {
            NIKKEI.symbol,
            "Hong Kong",
        }:
            self.closed_retries += 1
        else:
            return boundary
        return interval_delay


class MarketService:
    def __init__(
        self,
        source: MarketSource,
        source_name: str,
        index_order: tuple[str, ...] = (),
        cache_dir: Path | None = None,
        *,
        history_dir: Path | None = None,
        preconnect: Callable[[str], None] | None = None,
        read_limits: Callable[[], list[BreadthPoint]] | None = None,
    ) -> None:
        self.source = source
        self.index_order = index_order
        self._preconnect = preconnect
        self.archive = HistoryArchive(history_dir) if history_dir else None
        self._cache = (
            SnapshotCache(cache_dir, history_dir) if cache_dir is not None else None
        )
        self.snapshot = (
            self._cache.load(source_name) if self._cache else None
        ) or MarketSnapshot(source=source_name, generated_at=datetime.now(UTC))
        self._read_limits = read_limits
        self._limits = LimitHistory(
            self.snapshot.trade_date, self.snapshot.breadth.points
        )
        self._limit_task: asyncio.Task[None] | None = None
        self._retry_limits_at = 0.0
        self.updated = asyncio.Condition()
        self.revision = 0
        self._subscribers = 0
        self._stop = asyncio.Event()
        self._worker: asyncio.Task[None] | None = None
        self._resume_at: dict[str, float] = {}
        self._warming: set[str] = set()
        self._warmed = asyncio.Event()
        self._changes = LatestChanges()
        self._cache_lock = asyncio.Lock()
        self._stored_revision = 0
        self._session_confirmed = False
        self._cache_written_at: float | None = None

    @contextmanager
    def subscribe(self) -> Generator[None, None, None]:
        if self._subscribers == 0:
            self._stop = asyncio.Event()
            if self._worker is None or self._worker.done():
                self._worker = asyncio.create_task(self._run())
        self._subscribers += 1
        try:
            yield
        finally:
            self._subscribers -= 1
            if self._subscribers == 0:
                self._stop.set()

    async def warmup(self) -> None:
        self._warming = set(self.source.collectors())
        if not self._warming:
            return
        self._warmed.clear()
        with self.subscribe():
            await self._warmed.wait()
        await self.flush_cache()

    async def close(self) -> None:
        self._stop.set()
        await self.flush_cache()
        if self._worker is not None:
            await self._worker
            self._worker = None
        if self._limit_task:
            await self._limit_task
        await self.flush_cache()

    async def flush_cache(self) -> None:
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

    async def _run(self) -> None:
        while not self._stop.is_set():
            # Drain dispatched reads before a reconnect starts another collection.
            stop = self._stop
            await asyncio.gather(
                *(
                    self._collect(stop, name, collector)
                    for name, collector in self.source.collectors().items()
                )
            )
            if stop is self._stop:
                return

    async def _collect(
        self,
        stop: asyncio.Event,
        name: str,
        collector: Collector,
    ) -> None:
        loop = asyncio.get_running_loop()
        # Reconnecting during the same break reuses this feed's closing read.
        remaining = self._resume_at.get(name, 0) - loop.time()
        if name not in self._warming:
            await _wait_for_stop(stop, remaining)
        schedule = _CollectionSchedule(name, collector.interval)
        stream = collector.stream
        while not stop.is_set():
            started = loop.time()
            now = datetime.now(SHANGHAI)
            active, warming, until_boundary = schedule.window(now, stream is not None)
            try:
                # Before prewarm, the auction result only arrives via snapshots.
                if stream is not None and (
                    warming or (active and now >= continuous_open(now))
                ):
                    async with aclosing(
                        stream(stop, started + until_boundary)
                    ) as updates:
                        async for update in updates:
                            await self._accept(name, update)
                    failed = False
                elif (
                    warming
                    and not active
                    and self._preconnect
                    and name not in self._warming
                ):
                    await asyncio.to_thread(self._preconnect, name)
                    failed = False
                else:
                    update = await asyncio.to_thread(collector.read)
                    await self._accept(name, update)
                    failed = update is not None and update._read_failed
                    if not active and not warming and not failed:
                        self._resume_at[name] = started + until_boundary
            except Exception:
                log.exception("Market collection failed: %s", name)
                failed = True
                await self._accept(name, None)
            if stop.is_set():
                break
            delay = schedule.delay(loop.time() - started, until_boundary, failed)
            # A wait longer than the polling interval spans a market break.
            if delay > collector.interval and not warming:
                await asyncio.to_thread(self.source.release_client, name)
            await _wait_for_stop(stop, delay)

        await asyncio.to_thread(self.source.release_client, name)

    async def _accept(self, name: str, update: MarketUpdate | None) -> None:
        if update is not None and update.model_fields_set:
            await self._publish(update)
        if name in self._warming:
            self._warming.remove(name)
            if not self._warming:
                self._warmed.set()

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
        for row in rows:
            history.values.setdefault(row.time, (row.up, row.down))
        points = [p.model_copy() for p in self.snapshot.breadth.points]
        await self._publish(MarketUpdate(breadth_points=points))

    async def _publish(self, update: MarketUpdate) -> None:
        async with self.updated:
            # A restored auction snapshot can be newer than the latest minute bars.
            if (
                update.trade_date is not MISSING
                and self.snapshot.trade_date
                and update.trade_date < self.snapshot.trade_date
            ):
                return
            if update.apac is not MISSING and update.model_fields_set == {"apac"}:
                if all(quote in self.snapshot.apac for quote in update.apac):
                    return
            update.generated_at = datetime.now(UTC)
            if self._read_limits:
                if (
                    update.trade_date is not MISSING
                    and update.trade_date != self._limits.day
                ):
                    self._limits = LimitHistory(update.trade_date, [])
                    self._retry_limits_at = 0
                missing = self._limits.apply(
                    update,
                    self.snapshot.breadth.points
                    if self.snapshot.trade_date == self._limits.day
                    else [],
                    update.generated_at.astimezone(SHANGHAI),
                )
                if (
                    missing
                    and monotonic() >= self._retry_limits_at
                    and (self._limit_task is None or self._limit_task.done())
                ):
                    self._retry_limits_at = monotonic() + LIMIT_RETRY
                    self._limit_task = asyncio.create_task(
                        self._fill_limits(self._limits)
                    )
            self.snapshot, accepted = merge_update(
                self.snapshot, update, self.index_order
            )
            # Wait for a dated mainland observation before replacing a restored snapshot.
            # Later collectors also belong to this session, including on weekends.
            self._session_confirmed |= update.trade_date is not MISSING
            self.revision += 1
            self._changes.record(self.revision, accepted, self.snapshot)
            self.updated.notify_all()
        if self.archive and (
            update.index_charts
            or update.model_fields_set.intersection({"funding", "hong_kong", "apac"})
        ):
            await asyncio.to_thread(
                self.archive.record_update, accepted, datetime.now(SHANGHAI)
            )
        if not self._cache_lock.locked() and (
            self._cache_written_at is None
            or monotonic() - self._cache_written_at >= SNAPSHOT_INTERVAL
        ):
            await self.flush_cache()

    async def after(self, revision: int) -> tuple[int, MarketUpdate]:
        async with self.updated:
            await self.updated.wait_for(lambda: self.revision > revision)
            return self.revision, self._changes.since(revision, self.snapshot)
