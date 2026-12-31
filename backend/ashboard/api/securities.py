import asyncio
import logging
from collections.abc import AsyncGenerator
from contextlib import aclosing
from datetime import date, datetime
from itertools import islice
from re import fullmatch
from typing import Annotated, Literal

from eltdx.exceptions import EltdxError
from fastapi import APIRouter, Header, HTTPException, Query, Response
from fastapi.sse import EventSourceResponse, ServerSentEvent

from ashboard.api.profile_response import profile_response
from ashboard.api.shared import available, market, source, upstream
from ashboard.calendar import CALENDARS, MAINLAND, SHANGHAI, market_schedule
from ashboard.constants import REVIEW_DAYS
from ashboard.instruments import (
    DOMESTIC_INDEXES,
    INDEXES,
    QUOTE_SYMBOL,
    SHANGHAI_INDEX,
    STOCK_SYMBOL,
)
from ashboard.metrics import cache_lookup
from ashboard.models import Candle, PriceDay, SecurityQuote, SecurityRef, VolumeCandle
from ashboard.sources.eastmoney import read_index_candles
from ashboard.sources.etf import catalog as etf_catalog
from ashboard.sources.overseas import secid_for

SECURITY_STREAM_RETRY = 15  # Seconds.
SECURITY_SEARCH_LIMIT = 8
SECURITY_SYMBOLS_MAX_LENGTH = 7200

router = APIRouter(prefix="/api")
stock_list_lock = asyncio.Lock()
stock_list: list[SecurityRef] | None = None
stock_list_date: date | None = None


async def stock_catalog() -> list[SecurityRef]:
    """按北京时间自然日共享股票目录，空结果不缓存，后续请求可重试。"""
    global stock_list, stock_list_date
    waiting = stock_list_lock.locked()
    async with stock_list_lock:
        today = datetime.now(SHANGHAI).date()
        if stock_list is not None and stock_list_date == today:
            cache_lookup("stock_catalog", "wait" if waiting else "memory")
            return stock_list
        cache_lookup("stock_catalog", "load")
        rows = await asyncio.to_thread(source.queries.read_stock_list)
        if not rows:
            raise HTTPException(status_code=503)
        stock_list, stock_list_date = rows, today
        return rows


@router.get("/catalog")
async def catalog(
    q: str | None = None,
    kind: Literal["stock", "etf"] | None = None,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> list[SecurityRef]:
    rows = [] if kind == "etf" else list(await stock_catalog())
    if kind != "stock":
        with upstream():
            names = await asyncio.to_thread(etf_catalog)
        rows.extend(
            SecurityRef(symbol=code, name=name, kind="etf")
            for code, name in names.items()
        )
    if not q:
        return rows[:limit]
    query = q.casefold()
    matches = (
        row
        for row in rows
        if query in row.symbol.casefold() or query in row.name.casefold()
    )
    return list(islice(matches, limit or SECURITY_SEARCH_LIMIT))


def require_symbol(symbol: str) -> None:
    """仅校验沪深股票和 ETF 代码格式，指数由调用方另行处理。"""
    if not fullmatch(QUOTE_SYMBOL, symbol):
        raise HTTPException(status_code=404)


@router.get("/candles/{symbol}")
async def candles(
    symbol: str,
    response: Response,
    review: bool = False,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> list[VolumeCandle | Candle]:
    clock = MAINLAND
    if symbol in INDEXES and symbol not in DOMESTIC_INDEXES:
        instrument = INDEXES[symbol]
        clock = CALENDARS[instrument.session_key]
        rows = available(
            await asyncio.to_thread(read_index_candles, secid_for(instrument))
        )
    else:
        if symbol not in DOMESTIC_INDEXES:
            require_symbol(symbol)
        rows = available(await source.queries.series.get(symbol).candles())
    if review:
        now = datetime.now(SHANGHAI)
        rows = [row for row in rows if clock.is_closed_day(row.date, now)][
            -REVIEW_DAYS:
        ]
    if not rows:
        raise HTTPException(status_code=404)
    response.headers["Cache-Control"] = "no-store"
    return list(rows[-limit:] if limit else rows)


@router.get("/price-profile/{symbol}", response_model=list[PriceDay])
async def price_profile(
    symbol: str,
    days: Literal["5", "10", "20", "30"] = "20",
    base: str = "",
    accept_encoding: Annotated[str, Header()] = "",
) -> Response:
    if not fullmatch(STOCK_SYMBOL, symbol):
        raise HTTPException(status_code=404)
    series = source.queries.series
    now = datetime.now(SHANGHAI)
    history, index = await asyncio.gather(
        series.get(symbol).candles(), series.get(SHANGHAI_INDEX).candles()
    )
    history, index = available(history), available(index)
    if not index:
        raise HTTPException(status_code=503)
    if not history:
        raise HTTPException(status_code=404)
    rows = await source.queries.profiles.read(symbol, history, index, now, int(days))
    return await asyncio.to_thread(profile_response, rows, base, accept_encoding)


SecuritySymbols = Annotated[
    str,
    Query(
        max_length=SECURITY_SYMBOLS_MAX_LENGTH,
        pattern=rf"^{QUOTE_SYMBOL}(,{QUOTE_SYMBOL})*$",
    ),
]


@router.get("/stock-quotes")
def security_snapshots(symbols: SecuritySymbols) -> list[SecurityQuote]:
    return source.queries.read_security_quotes(list(dict.fromkeys(symbols.split(","))))


@router.get("/stock-quotes/events", response_class=EventSourceResponse)
async def security_quotes(symbols: SecuritySymbols) -> AsyncGenerator[ServerSentEvent]:
    codes = symbols.split(",")
    loop = asyncio.get_running_loop()
    while True:
        now = datetime.now(SHANGHAI)
        active, boundary = market_schedule("security quotes", now)
        if (
            active
            and market.snapshot.phase == "open"
            and market.snapshot.trade_date == now.date()
        ):
            try:
                async with aclosing(
                    source.queries.stream_security_quotes(codes, loop.time() + boundary)
                ) as updates:
                    async for quotes in updates:
                        if quotes:
                            yield ServerSentEvent(data=quotes)
            except (EltdxError, OSError) as error:
                logging.getLogger(__name__).warning(
                    "eltdx security quotes unavailable: %s", error
                )
            else:
                continue
            active, boundary = market_schedule(
                "security quotes", datetime.now(SHANGHAI)
            )
        await asyncio.sleep(
            min(SECURITY_STREAM_RETRY, boundary) if active else boundary
        )
