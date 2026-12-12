import asyncio
import logging
import platform
from collections.abc import AsyncIterator
from contextlib import aclosing, asynccontextmanager, suppress
from datetime import date, datetime
from importlib.metadata import version
from itertools import islice
from os import environ
from pathlib import Path
from re import fullmatch
from typing import Annotated

from eltdx import TdxClient
from eltdx.exceptions import EltdxError
from fastapi import Depends, FastAPI, HTTPException, Query, Response
from fastapi.responses import FileResponse
from fastapi.sse import EventSourceResponse, ServerSentEvent
from fastapi.staticfiles import StaticFiles

from ashboard.cache import CACHE_DIR
from ashboard.models import (
    Anomalies,
    Candle,
    MarketSnapshot,
    PricePoint,
    Quote,
    StockCandle,
    TurnoverPoint,
)
from ashboard.schedule import SHANGHAI, market_schedule
from ashboard.service import MarketService
from ashboard.sources.eltdx import EltdxSource
from ashboard.sources.quotes import DOMESTIC_INDEXES, HK_INDEX
from ashboard.sources.review import candles, review
from ashboard.sources.unusual import MAX_OFFSET
from ashboard.speech import CACHE_SIZE, configured_voice
from ashboard.speech import router as speech_router

source = EltdxSource(cache_dir=CACHE_DIR)
market = MarketService(
    source,
    "eltdx",
    (*[item[0] for item in DOMESTIC_INDEXES], HK_INDEX[1]),
    cache_dir=CACHE_DIR,
    streams={"index quotes": source.stream_index_quotes},
)
anomaly_history_lock = asyncio.Lock()
anomaly_chart_lock = asyncio.Lock()
previous_turnover_lock = asyncio.Lock()
stock_list_lock = asyncio.Lock()
stock_list: list[dict[str, str]] | None = None
stock_list_date: date | None = None


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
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


@app.get("/api/snapshot", response_model=MarketSnapshot)
async def snapshot() -> MarketSnapshot:
    return market.snapshot


@app.get("/api/review")
def review_candles(response: Response) -> list[Candle]:
    try:
        rows = candles()
    except (EltdxError, OSError) as error:
        raise HTTPException(status_code=503) from error
    if not rows:
        raise HTTPException(status_code=503)
    response.headers["Cache-Control"] = "private, max-age=300"
    return rows


@app.get("/api/review/{trade_date}")
def review_snapshot(trade_date: date, response: Response) -> MarketSnapshot:
    try:
        result = review(trade_date)
    except (EltdxError, OSError, ValueError, KeyError, IndexError) as error:
        raise HTTPException(status_code=503) from error
    if result is None:
        raise HTTPException(status_code=404)
    shanghai = result.indexes[0].points
    complete = shanghai and all(point.leading_value is not None for point in shanghai)
    response.headers["Cache-Control"] = "private, max-age=3600" if complete else "no-store"
    return result


@app.get("/api/stocks")
async def stocks(
    q: str | None = None, limit: Annotated[int, Query(ge=1)] = 8
) -> list[dict[str, str]]:
    global stock_list, stock_list_date
    async with stock_list_lock:
        today = datetime.now(SHANGHAI).date()
        if stock_list is None or stock_list_date != today:
            rows = await asyncio.to_thread(source.read_stock_list)
            if not rows:
                raise HTTPException(status_code=503)
            stock_list, stock_list_date = rows, today
        if not q:
            return stock_list
        query = q.casefold()
        matches = (
            row
            for row in stock_list
            if query in row["symbol"].casefold() or query in row["name"].casefold()
        )
        return list(islice(matches, limit))


STOCK_SYMBOL = (
    r"(?:sh(?:60|68)[0-9]{4}|sz(?:00|30)[0-9]{4}|bj(?:[48][0-9]{5}|920[0-9]{3}))"
)


@app.get("/api/stocks/{symbol}/candles")
def stock_candles(symbol: str, response: Response) -> list[StockCandle]:
    if not fullmatch(STOCK_SYMBOL, symbol):
        raise HTTPException(status_code=404)
    try:
        with TdxClient.from_hosts(timeout=3, probe_hosts=False) as client:
            # The first of 120 displayed sessions needs 23 earlier closes for BBI.
            bars = client.bars.get(symbol, period="day", count=120 + 23).bars
    except (EltdxError, OSError) as error:
        raise HTTPException(status_code=503) from error
    if not bars:
        raise HTTPException(status_code=404)
    response.headers["Cache-Control"] = "private, max-age=30"
    return [
        StockCandle(
            date=bar.time.date(),
            open=bar.open,
            high=bar.high,
            low=bar.low,
            close=bar.close,
            volume_lots=bar.volume_lots,
            amount=bar.amount,
        )
        for bar in bars
    ]


@app.get("/api/alert-quotes", response_class=EventSourceResponse)
async def alert_quotes(
    symbols: Annotated[
        str, Query(max_length=7200, pattern=rf"^{STOCK_SYMBOL}(,{STOCK_SYMBOL})*$")
    ],
) -> AsyncIterator[ServerSentEvent]:
    codes = symbols.split(",")
    loop = asyncio.get_running_loop()
    while True:
        now = datetime.now(SHANGHAI)
        active, boundary = market_schedule("alert quotes", now)
        if (
            active
            and market.snapshot.phase == "open"
            and market.snapshot.trade_date == now.date().isoformat()
        ):
            try:
                async with aclosing(
                    source.stream_alert_quotes(codes, loop.time() + boundary)
                ) as updates:
                    async for quotes in updates:
                        if quotes:
                            yield ServerSentEvent(data=quotes)
            except (EltdxError, OSError) as error:
                logging.getLogger(__name__).warning(
                    "eltdx alert quotes unavailable: %s", error
                )
            else:
                continue
            active, boundary = market_schedule("alert quotes", datetime.now(SHANGHAI))
        await asyncio.sleep(min(15, boundary) if active else boundary)


@app.get("/api/anomalies/{trade_date}/{symbol}/chart")
async def anomaly_chart(
    trade_date: date, symbol: str, response: Response
) -> list[PricePoint]:
    if not fullmatch(STOCK_SYMBOL, symbol):
        raise HTTPException(status_code=404)

    async with anomaly_chart_lock:
        if market.snapshot.trade_date != trade_date.isoformat():
            raise HTTPException(status_code=404)
        points = await asyncio.to_thread(source.read_anomaly_chart, trade_date, symbol)
    if points is None:
        raise HTTPException(status_code=503)
    response.headers["Cache-Control"] = "private, max-age=30"
    return points


@app.get("/api/alert-preview/{trade_date}/{symbol}")
async def alert_preview(trade_date: date, symbol: str, response: Response) -> Quote:
    points = await anomaly_chart(trade_date, symbol, response)
    quotes = await asyncio.to_thread(source.read_alert_quotes, [symbol])
    quote = quotes[0] if quotes else Quote(symbol=symbol, name=symbol)
    return quote.model_copy(update={"points": points})


@app.get("/api/anomalies/{trade_date}/history")
async def anomaly_history(
    trade_date: date, before: str = Query(pattern=r"^[0-9]{1,5}(,[0-9]{1,5}){2}$")
) -> Anomalies:
    offsets = tuple(map(int, before.split(",")))
    if any(offset > MAX_OFFSET + 1 for offset in offsets):
        raise HTTPException(status_code=422)
    async with anomaly_history_lock:
        if (
            market.snapshot.trade_date != trade_date.isoformat()
            or market.snapshot.anomalies.trade_date != trade_date.isoformat()
        ):
            raise HTTPException(status_code=404)
        page = await asyncio.to_thread(source.read_anomaly_history, trade_date, offsets)
    if page is None:
        raise HTTPException(status_code=503)
    return page


@app.get("/api/turnover/{trade_date}/previous")
async def previous_turnover(trade_date: date) -> list[TurnoverPoint]:
    async with previous_turnover_lock:
        if market.snapshot.trade_date != trade_date.isoformat():
            raise HTTPException(status_code=404)
        points = await asyncio.to_thread(source.read_previous_turnover, trade_date)
    if points is None:
        raise HTTPException(status_code=503)
    return points


async def market_subscription() -> AsyncIterator[None]:
    with market.subscribe():
        yield


@app.get(
    "/api/events",
    response_class=EventSourceResponse,
    dependencies=[Depends(market_subscription)],
)
async def events() -> AsyncIterator[ServerSentEvent]:
    current = market.snapshot
    trade_date = current.trade_date
    revision = market.revision
    yield ServerSentEvent(raw_data=current.model_dump_json(), event="snapshot")
    while True:
        revision, update = await market.after(revision)
        # A new session also clears fields that incremental events cannot reset.
        if market.snapshot.trade_date != trade_date:
            trade_date = market.snapshot.trade_date
            yield ServerSentEvent(
                raw_data=market.snapshot.model_dump_json(), event="snapshot"
            )
            continue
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
