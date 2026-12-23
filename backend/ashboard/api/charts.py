import asyncio
from datetime import date
from time import monotonic
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response

from ashboard.api.shared import available, market, require_session, source, upstream
from ashboard.api.stocks import stock_chart
from ashboard.constants import (
    CANDLES_MAX_AGE,
    DISTRIBUTION_TTL,
    ETF_CURSORS_MAX_LENGTH,
    ETF_SYMBOLS_MAX_LENGTH,
)
from ashboard.instruments import DOMESTIC_INDEXES
from ashboard.intraday import (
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
    TurnoverIntraday,
)
from ashboard.sources.etf import catalog, etf_days
from ashboard.sources.review import candles
from ashboard.sources.unusual import MAX_OFFSET

router = APIRouter(prefix="/api")
anomaly_history_lock = asyncio.Lock()
turnover_lock = asyncio.Lock()
distribution_lock = asyncio.Lock()
distribution_cache: tuple[str, float, BreadthDistribution] | None = None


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
            result = await asyncio.to_thread(source.queries.read_distribution)
        distribution_cache = phase, now + DISTRIBUTION_TTL, result
        return result


@router.get("/review")
def review_candles(response: Response) -> list[Candle]:
    with upstream():
        rows = candles()
    if not rows:
        raise HTTPException(status_code=503)
    response.headers["Cache-Control"] = f"private, max-age={CANDLES_MAX_AGE}"
    return rows


@router.get("/review/{trade_date}")
async def review_snapshot(trade_date: date, response: Response) -> MarketSnapshot:
    result = await review_day(trade_date, source.queries.turnovers)
    response.headers["Cache-Control"] = "no-store"
    return summary(result)


@router.get("/etfs")
def etfs() -> dict[str, str]:
    with upstream():
        return catalog()


@router.get("/etfs/{trade_date}")
def etf_intraday(
    trade_date: date,
    symbols: Annotated[
        str,
        Query(
            max_length=ETF_SYMBOLS_MAX_LENGTH,
            pattern=r"^(sh|sz)[0-9]{6}(,(sh|sz)[0-9]{6})*$",
        ),
    ],
    cursors: Annotated[str, Query(max_length=ETF_CURSORS_MAX_LENGTH)] = "",
) -> dict[str, EtfDay]:
    codes = symbols.split(",")
    previous = dict(zip(codes, cursors.split(","), strict=False))
    historical = market.snapshot.trade_date != trade_date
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
    if symbol in DOMESTIC_INDEXES or symbol == "breadth":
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
    if review or data.trade_date != trade_date:
        data = await review_day(trade_date, source.queries.turnovers)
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
        if market.snapshot.anomalies.trade_date != trade_date:
            raise HTTPException(status_code=404)
        page = await asyncio.to_thread(
            source.queries.read_anomaly_history, trade_date, offsets
        )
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
    if not review and trade_date == snapshot.trade_date:
        observed = snapshot.turnover.feed.as_of
        if observed and observed.date() != trade_date:
            raise HTTPException(status_code=404)
        points = snapshot.turnover.points
    elif not review and trade_date == snapshot.previous_trade_date:
        async with turnover_lock:
            points = available(
                await asyncio.to_thread(source.queries.read_turnover, trade_date)
            )
    else:
        points = await asyncio.to_thread(source.queries.turnovers.load, trade_date)
        if points is None:
            archived = await review_day(trade_date, source.queries.turnovers)
            points = archived.turnover.points
    if not points:
        raise HTTPException(status_code=404)
    return with_cursor(TurnoverIntraday(trade_date=trade_date, points=points), cursor)
