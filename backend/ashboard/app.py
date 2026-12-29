import asyncio
import logging
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager, suppress
from datetime import datetime
from importlib.metadata import version

from fastapi import FastAPI

from ashboard import assets
from ashboard.api import charts, events, securities, speech, transfer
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


app = FastAPI(title="A 股行情看板", version=version("ashboard"), lifespan=lifespan)
app.include_router(speech.router)
app.include_router(charts.router)
app.include_router(securities.router)
app.include_router(transfer.router)
app.include_router(events.router)
app.include_router(assets.router)
