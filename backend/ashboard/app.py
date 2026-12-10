import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.sse import EventSourceResponse, ServerSentEvent
from fastapi.staticfiles import StaticFiles

from ashboard.demo import demo_snapshot
from ashboard.models import MarketSnapshot
from ashboard.service import MarketService
from ashboard.sources.eltdx import EltdxSource

source = EltdxSource()
market = MarketService(source, "eltdx")
demo_market = demo_snapshot()


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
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
    return demo_market if demo else market.snapshot


@app.get("/api/events", response_class=EventSourceResponse)
async def events(demo: bool = False) -> AsyncIterator[ServerSentEvent]:
    current = demo_market if demo else market.snapshot
    while True:
        yield ServerSentEvent(raw_data=current.model_dump_json(), event="snapshot")
        if demo:
            await asyncio.Future()
        current = await market.after(current)


dist = Path("web/dist").resolve()
if dist.is_dir():
    app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/", include_in_schema=False)
    async def dashboard() -> FileResponse:
        return FileResponse(dist / "index.html")
