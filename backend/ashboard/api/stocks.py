import asyncio
import logging
from collections.abc import AsyncGenerator
from contextlib import aclosing
from datetime import date, datetime
from itertools import islice
from re import fullmatch
from typing import Annotated

from eltdx.exceptions import EltdxError
from fastapi import APIRouter, HTTPException, Query, Response
from fastapi.sse import EventSourceResponse, ServerSentEvent

from ashboard.api.shared import available, market, require_session, source
from ashboard.calendar import SHANGHAI, market_schedule
from ashboard.constants import (
    STOCK_SEARCH_LIMIT,
    STOCK_STREAM_RETRY,
    STOCK_SYMBOLS_MAX_LENGTH,
)
from ashboard.instruments import DOMESTIC_INDEXES, QUOTE_SYMBOL
from ashboard.models import PriceIntraday, Quote, StockCandle

router = APIRouter(prefix="/api")
stock_list_lock = asyncio.Lock()
stock_list: list[dict[str, str]] | None = None
stock_list_date: date | None = None


async def stock_catalog() -> list[dict[str, str]]:
    global stock_list, stock_list_date
    async with stock_list_lock:
        today = datetime.now(SHANGHAI).date()
        if stock_list is None or stock_list_date != today:
            rows = await asyncio.to_thread(source.queries.read_stock_list)
            if not rows:
                raise HTTPException(status_code=503)
            stock_list, stock_list_date = rows, today
        return stock_list


@router.get("/stocks")
async def stocks(
    q: str | None = None, limit: Annotated[int, Query(ge=1)] = STOCK_SEARCH_LIMIT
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


def require_symbol(symbol: str) -> None:
    if not fullmatch(QUOTE_SYMBOL, symbol):
        raise HTTPException(status_code=404)


@router.get("/stocks/{symbol}/candles")
async def stock_candles(symbol: str, response: Response) -> list[StockCandle]:
    if symbol not in DOMESTIC_INDEXES:
        require_symbol(symbol)
    rows = available(await source.queries.stocks.get(symbol).candles())
    if not rows:
        raise HTTPException(status_code=404)
    response.headers["Cache-Control"] = "no-store"
    return rows


StockSymbols = Annotated[
    str,
    Query(
        max_length=STOCK_SYMBOLS_MAX_LENGTH,
        pattern=rf"^{QUOTE_SYMBOL}(,{QUOTE_SYMBOL})*$",
    ),
]


@router.get("/stock-quotes")
def stock_snapshots(symbols: StockSymbols) -> list[Quote]:
    return source.queries.read_stock_quotes(list(dict.fromkeys(symbols.split(","))))


@router.get("/stock-quotes/events", response_class=EventSourceResponse)
async def stock_quotes(symbols: StockSymbols) -> AsyncGenerator[ServerSentEvent, None]:
    codes = symbols.split(",")
    loop = asyncio.get_running_loop()
    while True:
        now = datetime.now(SHANGHAI)
        active, boundary = market_schedule("stock quotes", now)
        if (
            active
            and market.snapshot.phase == "open"
            and market.snapshot.trade_date == now.date()
        ):
            try:
                async with aclosing(
                    source.queries.stream_stock_quotes(codes, loop.time() + boundary)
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
        await asyncio.sleep(min(STOCK_STREAM_RETRY, boundary) if active else boundary)


async def stock_chart(
    symbol: str, trade_date: date, response: Response
) -> PriceIntraday:
    require_symbol(symbol)
    require_session(trade_date)
    points = available(await source.queries.stocks.get(symbol).minutes(trade_date))
    response.headers["Cache-Control"] = "no-store"
    quote = market.snapshot.stock_quotes.get(symbol)
    return PriceIntraday(
        symbol=symbol,
        trade_date=trade_date,
        points=points,
        previous_close=quote.previous_close if quote else None,
    )
