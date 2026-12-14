import asyncio
import logging
import platform
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import asynccontextmanager, suppress
from datetime import datetime
from importlib.metadata import version
from os import environ
from pathlib import Path

from fastapi import Depends, FastAPI
from fastapi.responses import FileResponse
from fastapi.sse import EventSourceResponse, ServerSentEvent
from fastapi.staticfiles import StaticFiles

from ashboard.api import charts, stocks
from ashboard.api.shared import market, source
from ashboard.cache import CACHE_DIR
from ashboard.intraday import notification, summary
from ashboard.models import MarketSnapshot
from ashboard.schedule import SHANGHAI, market_schedule
from ashboard.speech import CACHE_SIZE, configured_voice
from ashboard.speech import router as speech_router


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncGenerator[None, None]:
    log = logging.getLogger("uvicorn.error")
    now = datetime.now(SHANGHAI)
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
    log.info(
        "语音 %s | MP3 流式传输 | 内存缓存 %d 条 | 磁盘长期缓存",
        configured_voice().description(),
        CACHE_SIZE,
    )
    warmup = asyncio.create_task(market.warmup())
    try:
        yield
    finally:
        warmup.cancel()
        with suppress(asyncio.CancelledError):
            await warmup
        await market.close()
        await asyncio.to_thread(source.close)


app = FastAPI(title="A 股行情看板", version=version("ashboard"), lifespan=lifespan)
app.include_router(speech_router)
app.include_router(charts.router)
app.include_router(stocks.router)


@app.get("/api/snapshot", response_model=MarketSnapshot)
async def snapshot() -> MarketSnapshot:
    return summary(market.snapshot)


async def market_subscription() -> AsyncIterator[None]:
    with market.subscribe():
        yield


@app.get(
    "/api/events",
    response_class=EventSourceResponse,
    dependencies=[Depends(market_subscription)],
)
async def events() -> AsyncGenerator[ServerSentEvent, None]:
    revision = market.revision
    while True:
        previous = market.snapshot
        yield ServerSentEvent(
            raw_data=summary(previous).model_dump_json(), event="snapshot"
        )
        while True:
            revision, update = await market.after(revision)
            # A new session clears fields that incremental events cannot reset.
            if market.snapshot.trade_date != previous.trade_date:
                break
            update = notification(update, previous)
            previous = market.snapshot
            yield ServerSentEvent(
                raw_data=update.model_dump_json(include=update.model_fields_set),
                event="update",
            )


dist = Path(
    environ.get("ASHBOARD_WEB_DIST", Path(__file__).resolve().parents[2] / "web/dist")
)
if dist.is_dir():
    app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/", include_in_schema=False)
    async def dashboard() -> FileResponse:
        return FileResponse(dist / "index.html")
