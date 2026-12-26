import asyncio
from collections.abc import AsyncGenerator, AsyncIterator
from datetime import datetime
from time import time_ns

from fastapi import APIRouter, Depends
from fastapi.sse import EventSourceResponse, ServerSentEvent

from ashboard.api.shared import market
from ashboard.calendar import SHANGHAI, session_changes
from ashboard.constants import CLOCK_INTERVAL
from ashboard.incremental import patch_adapter
from ashboard.models import Anomaly

router = APIRouter(prefix="/api")


async def market_subscription() -> AsyncIterator[None]:
    with market.scheduler.subscribe():
        yield


@router.get(
    "/events",
    response_class=EventSourceResponse,
    dependencies=[Depends(market_subscription)],
)
async def events() -> AsyncGenerator[ServerSentEvent, None]:
    loop = asyncio.get_running_loop()
    # Restored snapshots keep their original generated_at, even during long breaks.
    deadline = loop.time() + CLOCK_INTERVAL
    yield ServerSentEvent(event="clock", data=time_ns() // 1_000_000)
    revision = market.revision
    day = market.snapshot.trade_date
    pending: list[Anomaly] = []
    key = object()
    subscribers = market.alerts
    subscribers[key] = pending
    try:
        yield ServerSentEvent(
            raw_data=market.snapshot.model_dump_json(), event="snapshot"
        )
        changes = session_changes(datetime.now(SHANGHAI).date())
        if changes:
            yield ServerSentEvent(event="calendar", data=changes)
        while True:
            if loop.time() >= deadline:
                deadline = loop.time() + CLOCK_INTERVAL
                yield ServerSentEvent(event="clock", data=time_ns() // 1_000_000)
                current = session_changes(datetime.now(SHANGHAI).date())
                if current != changes:
                    changes = current
                    yield ServerSentEvent(event="calendar", data=changes)
            try:
                async with asyncio.timeout_at(deadline):
                    revision, patch = await market.after(revision)
            except TimeoutError:
                continue
            alerts = pending.copy()
            pending.clear()
            if market.snapshot.trade_date != day:
                day = market.snapshot.trade_date
                yield ServerSentEvent(
                    raw_data=market.snapshot.model_dump_json(), event="snapshot"
                )
            elif patch:
                yield ServerSentEvent(
                    raw_data=patch_adapter.dump_json(patch).decode(), event="update"
                )
            if alerts:
                yield ServerSentEvent(data=alerts, event="alerts")
    finally:
        del subscribers[key]
