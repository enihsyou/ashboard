import asyncio
import logging
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager, suppress
from datetime import datetime
from importlib.metadata import version

from fastapi import FastAPI

from ashboard import assets, metrics
from ashboard.api import analysis, charts, events, securities, speech, transfer
from ashboard.api.shared import market, source
from ashboard.calendar import SHANGHAI, market_schedule
from ashboard.closing import run_closing


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncGenerator[None]:
    log = logging.getLogger("uvicorn.error")
    now = datetime.now(SHANGHAI)
    active, _ = market_schedule("index quotes", now)
    log.info(
        "ashboard %s | 行情 %s %s | %s %s | A 股 %s",
        application.version,
        market.snapshot.source,
        version("eltdx"),
        now.strftime("%Y-%m-%d %H:%M:%S"),
        SHANGHAI,
        "交易中" if active else "休市",
    )
    warmup = asyncio.create_task(market.warmup())
    closing = asyncio.create_task(run_closing(market))
    try:
        yield
    finally:
        closing.cancel()
        with suppress(asyncio.CancelledError):
            await closing
        warmup.cancel()
        with suppress(asyncio.CancelledError):
            await warmup
        await market.close()
        await asyncio.to_thread(source.close)


def create_app() -> FastAPI:
    """组装看板应用，多个应用实例共用进程内的行情服务和数据源。"""
    app = FastAPI(title="A 股行情看板", version=version("ashboard"), lifespan=lifespan)
    api_routers = (
        analysis.router,
        speech.router,
        charts.router,
        securities.router,
        transfer.router,
        events.router,
    )
    for router in api_routers:
        app.include_router(router)
    if metrics.enabled:
        metrics.install(app, api_routers)
    app.include_router(assets.router)
    return app


app = create_app()
