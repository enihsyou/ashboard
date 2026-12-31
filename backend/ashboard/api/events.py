import asyncio
from collections.abc import AsyncGenerator, AsyncIterator, Iterator
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import datetime
from time import time_ns

from fastapi import APIRouter, Depends
from fastapi.sse import EventSourceResponse, ServerSentEvent

from ashboard.api.shared import market
from ashboard.calendar import SHANGHAI, session_changes
from ashboard.incremental import patch_adapter
from ashboard.models import MarketState, SessionChange
from ashboard.service import MarketStream

CLOCK_INTERVAL = 60  # Seconds between SSE clock updates.

router = APIRouter(prefix="/api")


@dataclass(slots=True)
class _Clock:
    loop: asyncio.AbstractEventLoop = field(default_factory=asyncio.get_running_loop)
    deadline: float = 0.0
    changes: dict[str, SessionChange] = field(default_factory=dict)

    def tick(self) -> Iterator[ServerSentEvent]:
        """到期时发出毫秒时间戳，仅在当日例外时段变化时追加日历事件。"""
        now = self.loop.time()
        if now < self.deadline:
            return
        self.deadline = now + CLOCK_INTERVAL
        # Restored snapshots keep their original generated_at, even during long breaks.
        timestamp_ms = time_ns() // 1_000_000
        yield ServerSentEvent(event="clock", data=timestamp_ms)

        today = datetime.fromtimestamp(timestamp_ms / 1_000, SHANGHAI).date()
        current = session_changes(today)
        if current == self.changes:
            return
        self.changes = current
        yield ServerSentEvent(event="calendar", data=current)


def _market_events(stream: MarketStream) -> Iterator[ServerSentEvent]:
    change, alerts, waves = stream.drain()
    match change:
        case MarketState():
            yield ServerSentEvent(raw_data=change.model_dump_json(), event="snapshot")
        case dict():
            yield ServerSentEvent(
                raw_data=patch_adapter.dump_json(change).decode(), event="update"
            )
    for wave in waves:
        yield ServerSentEvent(data=wave, event="wave")
    if alerts:
        yield ServerSentEvent(data=alerts, event="alerts")


async def market_subscription() -> AsyncIterator[None]:
    """让采集器的订阅覆盖整个 SSE 请求，断开连接时自动释放。"""
    with market.scheduler.subscribe():
        yield


@router.get(
    "/events",
    response_class=EventSourceResponse,
    dependencies=[Depends(market_subscription)],
)
async def events() -> AsyncGenerator[ServerSentEvent]:
    clock = _Clock()
    with market.subscribe() as stream:
        while True:
            for event in clock.tick():
                yield event
            for event in _market_events(stream):
                yield event
            with suppress(TimeoutError):
                async with asyncio.timeout_at(clock.deadline):
                    await stream.wait()
