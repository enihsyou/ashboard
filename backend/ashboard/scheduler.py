import asyncio
import logging
from collections.abc import AsyncGenerator, Awaitable, Callable, Generator
from contextlib import aclosing, contextmanager, suppress
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Protocol

from ashboard.calendar import (
    MAINLAND_FEEDS,
    SATURDAY,
    SHANGHAI,
    continuous_open,
    hours,
    market_schedule,
)
from ashboard.constants import PREWARM
from ashboard.instruments import APAC_SYMBOLS, HSTECH, NIKKEI
from ashboard.metrics import collector_delay, upstream_op
from ashboard.models import Observation

MIN_POLL_DELAY = 0.1  # Seconds.
CLOSED_RETRIES = 3
IDLE_GRACE = 5 * 60

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Collector:
    interval: float
    read: Callable[[], Observation | None]
    stream: (
        Callable[[asyncio.Event, float], AsyncGenerator[Observation | None]] | None
    ) = None


class MarketSource(Protocol):
    def collectors(self) -> dict[str, Collector]: ...

    def release_client(self, name: str) -> None: ...


def collector_op(name: str) -> str:
    """日常采集和收盘补采共用业务名，海外指数合并为一项。"""
    return "overseas" if name in APAC_SYMBOLS else name.replace(" ", "_")


async def _wait_for_stop(stop: asyncio.Event, delay: float) -> None:
    if delay > 0:
        with suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=delay)


@dataclass(frozen=True, slots=True)
class _Window:
    action: Literal["stream", "preconnect", "snapshot", "closing"]
    duration: float
    warming: bool = False


class _CollectionSchedule:
    def __init__(self, name: str, interval: float) -> None:
        self.name = name
        self.interval = interval
        self.closed_retries = 0

    def window(self, now: datetime, streaming: bool) -> _Window:
        """决定本轮采集方式和持续秒数，预热的流式订阅可跨过开盘时刻。"""
        active, boundary = market_schedule(self.name, now, prewarm=True)
        opening = continuous_open(now)
        mainland = self.name in MAINLAND_FEEDS and now.weekday() < SATURDAY
        if (
            mainland
            and opening - PREWARM <= now < opening
            and (clock := hours("CN", now.date()))
            and clock.is_open(opening)
        ):
            if streaming:
                # Keep a prewarmed subscription across the bell until the session ends.
                _, duration = market_schedule(self.name, opening)
                return _Window(
                    "stream",
                    (opening - now).total_seconds() + duration,
                    warming=True,
                )
            return _Window(
                "snapshot" if active else "preconnect", boundary, warming=True
            )
        if mainland and streaming and active and now < opening - PREWARM:
            # Before prewarm, the auction result only arrives via snapshots.
            boundary = (opening - PREWARM - now).total_seconds()
        if not active:
            return _Window("closing", boundary)
        return _Window(
            "stream" if streaming and now >= opening else "snapshot", boundary
        )

    def delay(self, elapsed: float, until_boundary: float, failed: bool) -> float:
        """计算下次采集前等待的秒数，同时更新休市重试次数。"""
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
            HSTECH.symbol,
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
        on_idle: Callable[[], None] | None = None,
    ) -> None:
        self.source = source
        self._publish = publish
        self._preconnect = preconnect
        self._on_idle = on_idle
        self._idle: asyncio.TimerHandle | None = None
        self._subscribers = 0
        self._stop = asyncio.Event()
        self._worker: asyncio.Task[None] | None = None
        self._resume_at: dict[str, float] = {}
        self._pending_warmup: set[str] = set()
        self._warmed = asyncio.Event()

    @contextmanager
    def subscribe(self) -> Generator[None]:
        """首个订阅者启动采集，短暂断连后复用仍在运行的采集器。"""
        if self._subscribers == 0:
            self._cancel_idle()
            if self._stop.is_set():
                self._stop = asyncio.Event()
            if self._worker is None or self._worker.done():
                self._worker = asyncio.create_task(self._run())
        self._subscribers += 1
        try:
            yield
        finally:
            self._subscribers -= 1
            if self._subscribers == 0 and not self._stop.is_set():
                self._idle = asyncio.get_running_loop().call_later(
                    IDLE_GRACE, self._stop_idle
                )

    def _cancel_idle(self) -> None:
        if self._idle is not None:
            self._idle.cancel()
            self._idle = None

    def _stop_idle(self) -> None:
        self._idle = None
        self._stop.set()
        if self._on_idle:
            self._on_idle()

    async def warmup(self) -> None:
        """临时订阅并等待各采集器完成首轮预热。"""
        self._pending_warmup = set(self.source.collectors())
        if not self._pending_warmup:
            return
        self._warmed.clear()
        with self.subscribe():
            await self._warmed.wait()

    async def close(self) -> None:
        """跳过空闲宽限期，等待已派发的读取结束并释放连接。"""
        self._cancel_idle()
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
        if name not in self._pending_warmup:
            await _wait_for_stop(stop, self._resume_at.get(name, 0) - loop.time())
        schedule = _CollectionSchedule(name, collector.interval)
        due = None
        while not stop.is_set():
            started = loop.time()
            if due is not None:
                collector_delay(collector_op(name), started - due)
            window = schedule.window(
                datetime.now(SHANGHAI), collector.stream is not None
            )
            deadline = started + window.duration
            failed = False
            try:
                if window.action == "stream" and collector.stream:
                    with upstream_op(collector_op(name)):
                        await self._consume(name, collector.stream(stop, deadline))
                elif (
                    window.action == "preconnect"
                    and self._preconnect
                    and name not in self._pending_warmup
                ):
                    await asyncio.to_thread(self._preconnect, name)
                else:
                    with upstream_op(collector_op(name)):
                        update = await asyncio.to_thread(collector.read)
                    await self._accept(name, update)
                    failed = update is not None and update.failed
                    if window.action == "closing" and not failed:
                        self._resume_at[name] = deadline
            except Exception:
                log.exception("Market collection failed: %s", name)
                failed = True
                await self._accept(name, None)
            if stop.is_set():
                break
            finished = loop.time()
            delay = schedule.delay(finished - started, window.duration, failed)
            due = finished + delay
            if window.action == "snapshot" and delay <= collector.interval:
                due = min(started + collector.interval, deadline)
            # A wait longer than the polling interval spans a market break.
            if delay > collector.interval and not window.warming:
                await asyncio.to_thread(self.source.release_client, name)
            await _wait_for_stop(stop, delay)

        await asyncio.to_thread(self.source.release_client, name)

    async def _consume(
        self, name: str, updates: AsyncGenerator[Observation | None]
    ) -> None:
        async with aclosing(updates):
            async for update in updates:
                await self._accept(name, update)

    async def _accept(self, name: str, update: Observation | None) -> None:
        if update is not None:
            await self._publish(update)
        if name in self._pending_warmup:
            self._pending_warmup.remove(name)
            if not self._pending_warmup:
                self._warmed.set()
