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
from ashboard.constants import CLOCK_INTERVAL
from ashboard.incremental import patch_adapter
from ashboard.models import MarketState, SessionChange
from ashboard.service import MarketStream

router = APIRouter(prefix="/api")


@dataclass(slots=True)
class _Clock:
    loop: asyncio.AbstractEventLoop = field(default_factory=asyncio.get_running_loop)
    deadline: float = 0.0
    changes: dict[str, SessionChange] = field(default_factory=dict)
    _due: bool = False

    def tick(self) -> ServerSentEvent | None:
        # Restored snapshots keep their original generated_at, even during long breaks.
        self._due = self.loop.time() >= self.deadline
        if not self._due:
            return None
        self.deadline = self.loop.time() + CLOCK_INTERVAL
        return ServerSentEvent(event="clock", data=time_ns() // 1_000_000)

    def calendar(self) -> ServerSentEvent | None:
        if not self._due:
            return None
        current = session_changes(datetime.now(SHANGHAI).date())
        if current == self.changes:
            return None
        self.changes = current
        return ServerSentEvent(event="calendar", data=current)


def _market_events(stream: MarketStream) -> Iterator[ServerSentEvent]:
    change, alerts = stream.drain()
    match change:
        case MarketState():
            yield ServerSentEvent(raw_data=change.model_dump_json(), event="snapshot")
        case dict():
            yield ServerSentEvent(
                raw_data=patch_adapter.dump_json(change).decode(), event="update"
            )
    if alerts:
        yield ServerSentEvent(data=alerts, event="alerts")


async def market_subscription() -> AsyncIterator[None]:
    with market.scheduler.subscribe():
        yield


@router.get(
    "/events",
    response_class=EventSourceResponse,
    dependencies=[Depends(market_subscription)],
)
async def events() -> AsyncGenerator[ServerSentEvent, None]:
    clock = _Clock()
    with market.subscribe() as stream:
        while True:
            if tick := clock.tick():
                yield tick
            for event in _market_events(stream):
                yield event
            if calendar := clock.calendar():
                yield calendar
            with suppress(TimeoutError):
                async with asyncio.timeout_at(clock.deadline):
                    await stream.wait()
