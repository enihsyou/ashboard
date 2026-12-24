import asyncio
import logging
import platform
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import asynccontextmanager, suppress
from datetime import datetime
from importlib.metadata import version
from os import environ
from pathlib import Path
from time import time_ns

from fastapi import Depends, FastAPI
from fastapi.responses import FileResponse
from fastapi.sse import EventSourceResponse, ServerSentEvent
from fastapi.staticfiles import StaticFiles

from ashboard.api import charts, speech, stocks, transfer
from ashboard.api.shared import market, source
from ashboard.cache import CACHE_DIR
from ashboard.calendar import SHANGHAI, market_schedule, session_changes
from ashboard.closing import run_closing
from ashboard.constants import CLOCK_INTERVAL
from ashboard.incremental import patch_adapter
from ashboard.models import Anomaly
from ashboard.sources import holidays


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncGenerator[None, None]:
    log = logging.getLogger("uvicorn.error")
    now = datetime.now(SHANGHAI)
    path = CACHE_DIR / "holidays.json"
    await asyncio.to_thread(holidays.refresh, path, now.date())
    active, _ = market_schedule("index quotes", now)
    log.info(
        "ashboard %s | Python %s | %s/%s | 缓存目录 %s",
        application.version,
        platform.python_version(),
        platform.system(),
        platform.machine(),
        CACHE_DIR,
    )
    log.info(
        "行情 %s %s | %s %s | A 股计划时段 %s | 启动预热，按订阅采集",
        market.snapshot.source,
        version("eltdx"),
        now.strftime("%Y-%m-%d %H:%M:%S"),
        SHANGHAI,
        "交易中" if active else "休市",
    )
    voice = speech.configured_voice()
    log.info(
        "语音 %s | MP3 流式传输 | 内存缓存 %d 条 | 磁盘长期缓存",
        voice.description() if voice else "未配置 MINIMAX_API_KEY",
        speech.CACHE_SIZE,
    )
    warmup = asyncio.create_task(market.warmup())
    daily = asyncio.create_task(holidays.refresh_daily(path))
    closing = asyncio.create_task(run_closing(market))
    try:
        yield
    finally:
        daily.cancel()
        with suppress(asyncio.CancelledError):
            await daily
        closing.cancel()
        with suppress(asyncio.CancelledError):
            await closing
        warmup.cancel()
        with suppress(asyncio.CancelledError):
            await warmup
        await market.close()
        await asyncio.to_thread(source.close)


app = FastAPI(title="A 股行情看板", version=version("ashboard"), lifespan=lifespan)
app.include_router(speech.router)
app.include_router(charts.router)
app.include_router(stocks.router)
app.include_router(transfer.router)


async def market_subscription() -> AsyncIterator[None]:
    with market.scheduler.subscribe():
        yield


@app.get(
    "/api/events",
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


dist = Path(
    environ.get("ASHBOARD_WEB_DIST", Path(__file__).resolve().parents[2] / "web/dist")
)
if dist.is_dir():
    app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/", include_in_schema=False)
    async def dashboard() -> FileResponse:
        return FileResponse(dist / "index.html")

    @app.api_route("/favicon.ico", methods=["GET", "HEAD"], include_in_schema=False)
    async def favicon() -> FileResponse:
        return FileResponse(dist / "favicon.ico", media_type="image/x-icon")

    @app.api_route(
        "/apple-touch-icon.png", methods=["GET", "HEAD"], include_in_schema=False
    )
    async def apple_touch_icon() -> FileResponse:
        return FileResponse(dist / "apple-touch-icon.png", media_type="image/png")
