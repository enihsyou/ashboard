import asyncio
import logging
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from time import monotonic

from pydantic import MISSING

from ashboard.cache import SnapshotCache
from ashboard.calendar import (
    SHANGHAI,
)
from ashboard.constants import (
    LIMIT_RETRY,
    SNAPSHOT_INTERVAL,
)
from ashboard.history import HistoryArchive
from ashboard.increments import LatestChanges
from ashboard.limits import LimitHistory
from ashboard.models import BreadthPoint, MarketSnapshot, MarketUpdate
from ashboard.scheduler import CollectorScheduler, MarketSource
from ashboard.snapshot import merge_update

log = logging.getLogger(__name__)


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
        self.index_order = index_order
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
        self.scheduler = CollectorScheduler(source, self._publish, preconnect)
        self._changes = LatestChanges()
        self._cache_lock = asyncio.Lock()
        self._stored_revision = 0
        self._session_confirmed = False
        self._cache_written_at: float | None = None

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
