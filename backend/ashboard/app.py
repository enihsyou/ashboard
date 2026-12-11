import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from os import environ
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.sse import EventSourceResponse, ServerSentEvent
from fastapi.staticfiles import StaticFiles

from ashboard.demo import demo_snapshot
from ashboard.models import MarketSnapshot
from ashboard.service import MarketService
from ashboard.sources.eltdx import EltdxSource
from ashboard.sources.quotes import DOMESTIC_INDEXES, HK_INDEX

source = EltdxSource()
market = MarketService(
    source, "eltdx", (*[item[0] for item in DOMESTIC_INDEXES], HK_INDEX[1])
)
demo_market = demo_snapshot()
demo_only = environ.get("ASHBOARD_DEMO") == "1"


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    if demo_only:
        yield
        return

    stop = asyncio.Event()
    worker = asyncio.create_task(market.run(stop))
    try:
        yield
    finally:
        stop.set()
        await worker
        await asyncio.to_thread(source.close)


app = FastAPI(title="A 股行情看板", lifespan=lifespan)


@app.get("/api/snapshot", response_model=MarketSnapshot)
async def snapshot(demo: bool = False) -> MarketSnapshot:
    return demo_market if demo or demo_only else market.snapshot


@app.get("/api/events", response_class=EventSourceResponse)
async def events(demo: bool = False) -> AsyncIterator[ServerSentEvent]:
    show_demo = demo or demo_only
    current = demo_market if show_demo else market.snapshot
    revision = market.revision
    yield ServerSentEvent(raw_data=current.model_dump_json(), event="snapshot")
    if show_demo:
        await asyncio.Future()
    while True:
        revision, update = await market.after(revision)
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
