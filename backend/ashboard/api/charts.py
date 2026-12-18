import asyncio
from datetime import date
from time import monotonic
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Response

from ashboard.api.shared import available, market, require_session, source, upstream
from ashboard.api.stocks import stock_chart
from ashboard.intraday import (
    complete,
    etf_delta,
    review_day,
    summary,
    with_cursor,
)
from ashboard.models import (
    AnomalyPage,
    BreadthDistribution,
    BreadthIntraday,
    Candle,
    EtfDay,
    MarketSnapshot,
    PriceIntraday,
    StockCandle,
    TurnoverIntraday,
)
from ashboard.sources.etf import catalog, etf_days
from ashboard.sources.market_candles import breadth_candles, funding_candles
from ashboard.sources.quotes import INDEXES, SHANGHAI_INDEX
from ashboard.sources.review import candles
from ashboard.sources.unusual import MAX_OFFSET

router = APIRouter(prefix="/api")
anomaly_history_lock = asyncio.Lock()
turnover_lock = asyncio.Lock()
distribution_lock = asyncio.Lock()
distribution_cache: tuple[str, float, BreadthDistribution] | None = None
market_candle_lock = asyncio.Lock()
market_candle_cache: dict[str, list[StockCandle]] = {}
market_candle_day: str | None = None


@router.get("/market-candles/{symbol}")
async def market_candles(symbol: Literal["funding", "up", "down"]) -> list[StockCandle]:
    global market_candle_day
    async with market_candle_lock:
        day = market.snapshot.trade_date
        if not day:
            raise HTTPException(status_code=503)
        if day != market_candle_day:
            market_candle_cache.clear()
            market_candle_day = day
        if symbol not in market_candle_cache:
            calendar = available(await source.stocks.get(SHANGHAI_INDEX).candles())
            days = [row.date for row in calendar if row.date.isoformat() < day][-19:]
            if not days:
                raise HTTPException(status_code=503)
            if symbol == "funding":
                market_candle_cache[symbol] = await asyncio.to_thread(
                    funding_candles, days
                )
            else:
                with upstream():
                    history = await asyncio.to_thread(breadth_candles, days)
                if not history["up"]:
                    raise HTTPException(status_code=503)
                market_candle_cache.update(history)
        return market_candle_cache[symbol]


@router.get("/breadth/distribution")
async def breadth_distribution() -> BreadthDistribution:
    global distribution_cache
    async with distribution_lock:
        now = monotonic()
        phase = market.snapshot.phase
        if distribution_cache is not None:
            cached_phase, until, result = distribution_cache
            if phase == cached_phase and now < until:
                return result
        with upstream():
            result = await asyncio.to_thread(source.read_distribution)
        distribution_cache = phase, now + 60, result
        return result


@router.get("/review")
def review_candles(response: Response) -> list[Candle]:
    with upstream():
        rows = candles()
    if not rows:
        raise HTTPException(status_code=503)
    response.headers["Cache-Control"] = "private, max-age=300"
    return rows


@router.get("/review/{trade_date}")
async def review_snapshot(trade_date: date, response: Response) -> MarketSnapshot:
    result = await review_day(trade_date, source.turnovers)
    response.headers["Cache-Control"] = (
        "private, max-age=3600" if complete(result) else "no-store"
    )
    return summary(result)


@router.get("/etfs")
def etfs() -> dict[str, str]:
    with upstream():
        return catalog()


@router.get("/etfs/{trade_date}")
def etf_intraday(
    trade_date: date,
    symbols: Annotated[
        str, Query(max_length=576, pattern=r"^(sh|sz)[0-9]{6}(,(sh|sz)[0-9]{6})*$")
    ],
    cursors: Annotated[str, Query(max_length=1856)] = "",
) -> dict[str, EtfDay]:
    codes = symbols.split(",")
    previous = dict(zip(codes, cursors.split(","), strict=False))
    historical = market.snapshot.trade_date != trade_date.isoformat()
    with upstream():
        days = etf_days(trade_date, codes, historical)
    if historical:
        return days
    return {
        code: etf_delta(day, previous.get(code), code, trade_date)
        for code, day in days.items()
    }


@router.get("/intraday/{symbol}")
async def intraday(
    symbol: str,
    trade_date: Annotated[date, Query(alias="date")],
    response: Response,
    review: bool = False,
    cursor: str | None = None,
) -> PriceIntraday | BreadthIntraday:
    if symbol in INDEXES or symbol == "breadth":
        response.headers["Cache-Control"] = "no-store"
        chart = await market_chart(symbol, trade_date, review)
    elif review:
        raise HTTPException(status_code=404)
    else:
        chart = await stock_chart(symbol, trade_date, response)
    return chart if review else with_cursor(chart, cursor)


async def market_chart(
    symbol: str, trade_date: date, review: bool
) -> PriceIntraday | BreadthIntraday:
    data = market.snapshot
    # A closed-day review can have a more complete leading line than the live snapshot.
    if review or data.trade_date != trade_date.isoformat():
        data = await review_day(trade_date, source.turnovers)
    if symbol == "breadth":
        return BreadthIntraday(trade_date=trade_date, points=data.breadth.points)
    quote = next((q for q in data.indexes if q.symbol == symbol), None)
    if quote is None:
        raise HTTPException(status_code=404)
    if (
        quote.chart_feed
        and quote.chart_feed.as_of
        and quote.chart_feed.as_of.date() != trade_date
    ):
        raise HTTPException(status_code=404)
    return PriceIntraday(
        symbol=symbol,
        trade_date=trade_date,
        previous_close=quote.previous_close,
        points=quote.points,
    )


@router.get("/anomalies/{trade_date}/history")
async def anomaly_history(
    trade_date: date, before: str = Query(pattern=r"^[0-9]{1,5},[0-9]{1,5}$")
) -> AnomalyPage:
    offsets = tuple(map(int, before.split(",")))
    if any(offset > MAX_OFFSET + 1 for offset in offsets):
        raise HTTPException(status_code=422)
    async with anomaly_history_lock:
        require_session(trade_date)
        if market.snapshot.anomalies.trade_date != trade_date.isoformat():
            raise HTTPException(status_code=404)
        page = await asyncio.to_thread(source.read_anomaly_history, trade_date, offsets)
    return available(page)


@router.get("/turnover")
async def turnover(
    trade_date: Annotated[date, Query(alias="date")],
    response: Response,
    cursor: str | None = None,
    review: bool = False,
) -> TurnoverIntraday:
    response.headers["Cache-Control"] = "no-store"
    snapshot = market.snapshot
    day = trade_date.isoformat()
    if not review and day == snapshot.trade_date:
        observed = snapshot.turnover.feed.as_of
        if observed and observed.date() != trade_date:
            raise HTTPException(status_code=404)
        points = snapshot.turnover.points
    elif not review and day == snapshot.previous_trade_date:
        async with turnover_lock:
            points = available(
                await asyncio.to_thread(source.read_turnover, trade_date)
            )
    else:
        points = await asyncio.to_thread(source.turnovers.load, trade_date)
        if points is None:
            archived = await review_day(trade_date, source.turnovers)
            points = archived.turnover.points
    if not points:
        raise HTTPException(status_code=404)
    return with_cursor(TurnoverIntraday(trade_date=trade_date, points=points), cursor)
