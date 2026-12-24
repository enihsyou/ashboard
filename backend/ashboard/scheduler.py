import asyncio
import logging
from collections.abc import AsyncGenerator, Awaitable, Callable, Generator
from contextlib import aclosing, contextmanager, suppress
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from ashboard.calendar import (
    MAINLAND_FEEDS,
    SATURDAY,
    SHANGHAI,
    continuous_open,
    hours,
    market_schedule,
)
from ashboard.constants import (
    CLOSED_RETRIES,
    MIN_POLL_DELAY,
    PREWARM,
)
from ashboard.instruments import NIKKEI
from ashboard.models import Observation

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Collector:
    interval: float
    read: Callable[[], Observation | None]
    stream: (
        Callable[[asyncio.Event, float], AsyncGenerator[Observation | None, None]]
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
        clock = hours("CN", now.date())
        warming = (
            opening - PREWARM <= now < opening
            and clock is not None
            and clock.is_open(opening)
        )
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


class CollectorScheduler:
    def __init__(
        self,
        source: MarketSource,
        publish: Callable[[Observation], Awaitable[None]],
        preconnect: Callable[[str], None] | None,
    ) -> None:
        self.source = source
        self._publish = publish
        self._preconnect = preconnect
        self._subscribers = 0
        self._stop = asyncio.Event()
        self._worker: asyncio.Task[None] | None = None
        self._resume_at: dict[str, float] = {}
        self._warming: set[str] = set()
        self._warmed = asyncio.Event()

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

    async def close(self) -> None:
        self._stop.set()
        if self._worker is not None:
            await self._worker
            self._worker = None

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
                    failed = update is not None and update.failed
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

    async def _accept(self, name: str, update: Observation | None) -> None:
        if update is not None:
            await self._publish(update)
        if name in self._warming:
            self._warming.remove(name)
            if not self._warming:
                self._warmed.set()
