import asyncio
import logging
from collections.abc import AsyncGenerator
from contextlib import aclosing
from datetime import date, datetime
from itertools import islice
from re import fullmatch
from typing import Annotated, cast

from eltdx.exceptions import EltdxError
from eltdx.models.kline import KlineSeries
from fastapi import APIRouter, HTTPException, Query, Response
from fastapi.sse import EventSourceResponse, ServerSentEvent

from ashboard.api.shared import available, market, require_session, source, upstream
from ashboard.models import PriceIntraday, PricePoint, Quote, StockCandle
from ashboard.schedule import SHANGHAI, market_schedule
from ashboard.sources.anomaly_quotes import EXCHANGES
from ashboard.sources.clients import tdx_client

router = APIRouter(prefix="/api")
stock_list_lock = asyncio.Lock()
stock_list: list[dict[str, str]] | None = None
stock_list_date: date | None = None


async def stock_catalog() -> list[dict[str, str]]:
    global stock_list, stock_list_date
    async with stock_list_lock:
        today = datetime.now(SHANGHAI).date()
        if stock_list is None or stock_list_date != today:
            rows = await asyncio.to_thread(source.read_stock_list)
            if not rows:
                raise HTTPException(status_code=503)
            stock_list, stock_list_date = rows, today
        return stock_list


@router.get("/stocks")
async def stocks(
    q: str | None = None, limit: Annotated[int, Query(ge=1)] = 8
) -> list[dict[str, str]]:
    rows = await stock_catalog()
    if not q:
        return rows
    query = q.casefold()
    matches = (
        row
        for row in rows
        if query in row["symbol"].casefold() or query in row["name"].casefold()
    )
    return list(islice(matches, limit))


STOCK_SYMBOL = r"(?:sh(?:60|68)[0-9]{4}|sz(?:00|30)[0-9]{4})"


def require_stock(symbol: str) -> None:
    if not fullmatch(STOCK_SYMBOL, symbol):
        raise HTTPException(status_code=404)


@router.get("/stocks/{symbol}/candles")
def stock_candles(symbol: str, response: Response) -> list[StockCandle]:
    require_stock(symbol)
    with upstream(), tdx_client() as client:
        # The first of 120 displayed sessions needs 23 earlier closes for BBI.
        series = cast(
            KlineSeries, client.bars.get(symbol, period="day", count=120 + 23)
        )
    if not series.bars:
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
        for bar in series.bars
    ]


@router.get("/stock-quotes/events", response_class=EventSourceResponse)
async def stock_quotes(
    symbols: Annotated[
        str, Query(max_length=7200, pattern=rf"^{STOCK_SYMBOL}(,{STOCK_SYMBOL})*$")
    ],
) -> AsyncGenerator[ServerSentEvent, None]:
    codes = symbols.split(",")
    loop = asyncio.get_running_loop()
    while True:
        now = datetime.now(SHANGHAI)
        active, boundary = market_schedule("stock quotes", now)
        if (
            active
            and market.snapshot.phase == "open"
            and market.snapshot.trade_date == now.date().isoformat()
        ):
            try:
                async with aclosing(
                    source.stream_stock_quotes(codes, loop.time() + boundary)
                ) as updates:
                    async for quotes in updates:
                        if quotes:
                            yield ServerSentEvent(data=quotes)
            except (EltdxError, OSError) as error:
                logging.getLogger(__name__).warning(
                    "eltdx stock quotes unavailable: %s", error
                )
            else:
                continue
            active, boundary = market_schedule("stock quotes", datetime.now(SHANGHAI))
        await asyncio.sleep(min(15, boundary) if active else boundary)


async def stock_points(
    trade_date: date, symbol: str, response: Response
) -> list[PricePoint]:
    require_stock(symbol)
    require_session(trade_date)
    points = available(await source.read_anomaly_chart(trade_date, symbol))
    response.headers["Cache-Control"] = "private, max-age=30"
    return points


async def stock_chart(
    symbol: str, trade_date: date, response: Response
) -> PriceIntraday:
    points = await stock_points(trade_date, symbol, response)
    anomalies = market.snapshot.anomalies
    previous_close = None
    if anomalies.trade_date == trade_date.isoformat():
        for item in anomalies.items:
            if item.symbol == symbol and item.quote:
                previous_close = item.quote.previous_close
                break
    return PriceIntraday(
        symbol=symbol,
        trade_date=trade_date,
        points=points,
        previous_close=previous_close,
    )


@router.get("/alert-preview/{trade_date}/{symbol}")
async def alert_preview(trade_date: date, symbol: str, response: Response) -> Quote:
    points = await stock_points(trade_date, symbol, response)
    quotes = await asyncio.to_thread(source.read_stock_quotes, [symbol])
    quote = (
        quotes[0]
        if quotes
        else Quote(
            symbol=symbol, name=symbol, market=EXCHANGES[symbol[:2]], currency="CNY"
        )
    )
    return quote.model_copy(update={"points": points})
