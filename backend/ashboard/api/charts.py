import asyncio
from datetime import date, datetime
from time import monotonic
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response

from ashboard.api.shared import (
    archive,
    available,
    market,
    require_session,
    source,
    upstream,
)
from ashboard.api.stocks import require_symbol
from ashboard.cache_utils import SingleFlightCache
from ashboard.calendar import (
    AUCTION,
    CALENDARS,
    MAINLAND,
    SHANGHAI,
    minute_of_day,
    session_changes,
)
from ashboard.constants import (
    CLOSING_AUCTION_MINUTES,
    DISTRIBUTION_TTL,
    PARTIAL_REVIEW_TTL,
    QUOTE_DELAY,
    REVIEW_CACHE_SIZE,
    REVIEW_TTL,
    SERIES_CURSORS_MAX_LENGTH,
    SERIES_SYMBOLS_MAX_LENGTH,
)
from ashboard.history import complete_session, merge_series
from ashboard.instruments import DOMESTIC_INDEXES, INDEXES, security
from ashboard.intraday import MARKET_SERIES, SeriesStore, series_delta
from ashboard.models import (
    AnomalyPage,
    BreadthDistribution,
    EtfSeries,
    IndexMeta,
    MarketMeta,
    MarketState,
    PriceSeries,
    Series,
    StockQuote,
    TurnoverSeries,
)
from ashboard.sources.etf import etf_days
from ashboard.sources.review import review as read_review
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


@router.get("/meta")
def meta() -> MarketMeta:
    return MarketMeta(
        changes=session_changes(datetime.now(SHANGHAI).date()),
        sessions={key: clock.sessions_minutes() for key, clock in CALENDARS.items()},
        auction=AUCTION.minutes,
        closing_auction=minute_of_day(MAINLAND.close) - CLOSING_AUCTION_MINUTES,
        quote_delay_ms=int(QUOTE_DELAY.total_seconds() * 1000),
        indexes=[
            IndexMeta.model_validate(item, from_attributes=True)
            for item in INDEXES.values()
        ],
    )


_reviews = SingleFlightCache[date, tuple[MarketState, SeriesStore]](REVIEW_CACHE_SIZE)


async def review_day(day: date) -> tuple[MarketState, SeriesStore]:
    def load() -> tuple[MarketState, SeriesStore]:
        result = read_review(day, archive)
        if not result:
            raise HTTPException(status_code=404)
        return result

    def lifetime(result: tuple[MarketState, SeriesStore]) -> float:
        state, series = result
        complete = (
            day < datetime.now(SHANGHAI).date()
            and state.funding.current
            and all(
                isinstance(line := series.rows.get(symbol), PriceSeries)
                and line.points
                and all(p.leading_value is not None for p in line.points)
                for symbol in DOMESTIC_INDEXES
            )
        )
        return REVIEW_TTL if complete else PARTIAL_REVIEW_TTL

    with upstream():
        return await asyncio.to_thread(_reviews.get, day, load, ttl=lifetime)


@router.get("/state/{trade_date}")
async def state(trade_date: date, response: Response) -> MarketState:
    response.headers["Cache-Control"] = "no-store"
    return (await review_day(trade_date))[0]


async def market_line(key: str, day: date, review: bool) -> Series | None:
    current = market.series.rows.get(key)
    if not review:
        if current and current.trade_date == day:
            return current
        if market.snapshot.trade_date == day:
            return None
    if key == "turnover":
        async with turnover_lock:
            points = await asyncio.to_thread(archive.turnover, day)
            if not points and not review and day == market.snapshot.previous_trade_date:
                points = await asyncio.to_thread(source.queries.read_turnover, day)
        if points:
            return TurnoverSeries(trade_date=day, points=points)
    return (await review_day(day))[1].rows.get(key)


async def security_lines(day: date, codes: list[str], live: bool) -> dict[str, Series]:
    saved = {} if live else await asyncio.to_thread(archive.read, day)
    result = {key: saved[key] for key in codes if key in saved}
    allow_partial = bool(result)
    etfs: list[str] = []
    for key in codes:
        prior = saved.get(key)
        if prior and complete_session(prior):
            continue
        if security(key, key).kind == "etf":
            etfs.append(key)
            continue
        stock = source.queries.stocks.get(key)
        if live:
            points = available(await stock.minutes(day))
        else:
            points = []
            with upstream(allow_partial=allow_partial):
                points = await asyncio.to_thread(stock.historical_minutes, day)
            if not points:
                continue
        quote = market.snapshot.stocks.get(key) if live else prior
        line = PriceSeries(
            symbol=key,
            trade_date=day,
            points=points,
            previous_close=quote.previous_close
            if isinstance(quote, (StockQuote, PriceSeries))
            else None,
        )
        result[key] = merge_series(prior, line)
    if etfs:
        fetched: dict[str, EtfSeries] = {}
        with upstream(allow_partial=allow_partial):
            fetched = await asyncio.to_thread(etf_days, day, etfs, not live)
        complete: list[Series] = []
        for key, data in fetched.items():
            line = merge_series(saved.get(key), data)
            result[key] = line
            if complete_session(line):
                complete.append(line)
        if complete and archive.directory:
            await asyncio.to_thread(archive.append, complete)
    return result


@router.get("/series")
async def series(
    symbols: Annotated[
        str,
        Query(
            min_length=1,
            max_length=SERIES_SYMBOLS_MAX_LENGTH,
            pattern=r"^[A-Za-z0-9]+(,[A-Za-z0-9]+)*$",
        ),
    ],
    trade_date: Annotated[date, Query(alias="date")],
    response: Response,
    cursors: Annotated[str, Query(max_length=SERIES_CURSORS_MAX_LENGTH)] = "",
    review: bool = False,
) -> dict[str, Series]:
    response.headers["Cache-Control"] = "no-store"
    codes = symbols.split(",")
    previous = dict(zip(codes, cursors.split(","), strict=False))
    requested = dict.fromkeys(codes)
    securities = [key for key in requested if key not in MARKET_SERIES]
    for key in securities:
        require_symbol(key)
    live = market.snapshot.trade_date == trade_date and not review
    rows = await security_lines(trade_date, securities, live) if securities else {}
    result: dict[str, Series] = {}
    for key in requested:
        line = (
            rows.get(key)
            if key in securities
            else await market_line(key, trade_date, review)
        )
        if line and line.trade_date == trade_date:
            result[key] = series_delta(line, previous.get(key))
    return result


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
