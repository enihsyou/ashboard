import asyncio
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from time import monotonic
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response
from fastapi.sse import EventSourceResponse, ServerSentEvent

from ashboard.api.securities import require_symbol
from ashboard.api.shared import (
    archive,
    available,
    market,
    require_session,
    source,
    upstream,
)
from ashboard.cache_utils import SingleFlightCache
from ashboard.calendar import (
    AUCTION,
    CALENDARS,
    MAINLAND,
    MAINLAND_MINUTES,
    OPENING_TIME,
    QUOTE_DELAY,
    SHANGHAI,
    minute_of_day,
    session_changes,
)
from ashboard.constants import MINUTE, REVIEW_DAYS
from ashboard.history import complete_session, merge_series
from ashboard.instruments import DOMESTIC_INDEXES, INDEXES, security
from ashboard.intraday import MARKET_SERIES, SeriesStore, series_delta
from ashboard.metrics import SeriesBatch, cache_lookup, series_batch, series_response
from ashboard.models import (
    AnomalyPage,
    BreadthDistribution,
    EtfActivity,
    EtfFrame,
    EtfProduct,
    EtfSeries,
    IndexMeta,
    IndexPriceSeries,
    MarketMeta,
    MarketState,
    PriceSeries,
    SecurityQuote,
    SecurityRef,
    Series,
    TurnoverSeries,
)
from ashboard.sources.etf import (
    ETF_RETRY,
    broad_etfs,
    etf_days,
    synchronous_volume,
    volume_hits,
)
from ashboard.sources.review import review as read_review
from ashboard.sources.unusual import MAX_OFFSET

CLOSING_AUCTION_MINUTES = 3
REVIEW_CACHE_SIZE = 8
REVIEW_TTL = 3600  # Seconds.
PARTIAL_REVIEW_TTL = 30
DISTRIBUTION_TTL = 60
ETF_PUBLISH_DELAY = 3  # Allow minute bars to settle.
SERIES_SYMBOLS_MAX_LENGTH = 576
SERIES_CURSORS_MAX_LENGTH = 1856

router = APIRouter(prefix="/api")
anomaly_history_lock = asyncio.Lock()
turnover_lock = asyncio.Lock()
distribution_lock = asyncio.Lock()
distribution_cache: tuple[str, float, BreadthDistribution] | None = None


@router.get("/breadth/distribution")
async def breadth_distribution() -> BreadthDistribution:
    global distribution_cache
    waiting = distribution_lock.locked()
    async with distribution_lock:
        now = monotonic()
        phase = market.snapshot.phase
        if distribution_cache is not None:
            cached_phase, until, result = distribution_cache
            if phase == cached_phase and now < until:
                cache_lookup("breadth_distribution", "wait" if waiting else "memory")
                return result
        cache_lookup("breadth_distribution", "load")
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
        review_days=REVIEW_DAYS,
        quote_delay_ms=int(QUOTE_DELAY.total_seconds() * 1000),
        indexes=[
            IndexMeta.model_validate(item, from_attributes=True)
            for item in INDEXES.values()
        ],
    )


_reviews = SingleFlightCache[date, tuple[MarketState, SeriesStore]](
    "review", REVIEW_CACHE_SIZE
)


async def review_day(day: date) -> tuple[MarketState, SeriesStore]:
    """按交易日共享复盘快照和分时，当天或数据不完整时缩短缓存时间。"""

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
                isinstance(line := series.rows.get(symbol), IndexPriceSeries)
                and complete_session(line)
                and all(
                    p.leading_value is not None
                    for p in line.points
                    if p.time != OPENING_TIME
                )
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
    """读取市场或指数分时，复盘时跳过实时缓存，即使选择当天也一样。"""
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


async def security_lines(
    day: date, codes: list[str], live: bool, batch: SeriesBatch
) -> dict[str, Series]:
    """批量读取股票和 ETF 分时。复盘时优先使用归档，再补取缺失或不完整的序列。"""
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
        stock = source.queries.series.get(key)
        with batch.stock():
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
            if isinstance(quote, (SecurityQuote, PriceSeries))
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
    with series_batch(live, len(requested)) as batch:
        rows = (
            await security_lines(trade_date, securities, live, batch)
            if securities
            else {}
        )
        result: dict[str, Series] = {}
        for key in requested:
            line = (
                rows.get(key)
                if key in securities
                else await market_line(key, trade_date, review)
            )
            if line and line.trade_date == trade_date:
                cursor = previous.get(key)
                delta = series_delta(line, cursor)
                series_response(
                    delta.kind, cursor, delta.replace_from, len(delta.points)
                )
                result[key] = delta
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


# Subscribers share the same computation, including the initial historical backfill.
@dataclass(slots=True)
class _ActivitySnapshot:
    frame: EtfFrame
    lines: dict[str, EtfSeries]


_activity = SingleFlightCache[date, _ActivitySnapshot](
    "etf_activity", REVIEW_CACHE_SIZE
)
_rosters = SingleFlightCache[date, dict[str, EtfProduct]](
    "etf_roster", REVIEW_CACHE_SIZE
)


def _roster(day: date) -> dict[str, EtfProduct]:
    saved = archive.etf_roster(day)
    if saved is not None:
        return saved
    today = datetime.now(SHANGHAI).date()
    result = broad_etfs(today)
    # F10 only exposes current assets. Never persist today's list as a past observation.
    if day == today:
        archive.remember_etfs(day, result)
    return result


def _read_activity(
    day: date, previous: _ActivitySnapshot | None = None
) -> _ActivitySnapshot:
    names = _rosters.get(day, lambda: _roster(day))
    saved = archive.read(day)
    lines = {
        key: line
        for key, line in saved.items()
        if key in names
        and isinstance(line, EtfSeries)
        and line.floor is not None
        and complete_session(line)
    }
    missing = [symbol for symbol in names if symbol not in lines]
    if missing:
        fetched = etf_days(day, missing, day < datetime.now(SHANGHAI).date())
        if not fetched and not lines:
            raise ValueError(f"No ETF minutes for {day}")
        lines.update(fetched)
        archive.append([line for line in fetched.values() if complete_session(line)])
    prior_hits = (
        {row.target.symbol: row.hits for row in previous.frame.rows} if previous else {}
    )
    activity = []
    for symbol, product in names.items():
        line = lines.get(symbol)
        activity.append(
            EtfActivity(
                target=SecurityRef(symbol=symbol, name=product.name, kind="etf"),
                latest=line.points[-1].index if line and line.points else -1,
                hits=volume_hits(
                    line,
                    previous.lines.get(symbol) if previous else None,
                    prior_hits.get(symbol),
                )
                if line
                else [],
            )
        )
    frame = EtfFrame(rows=activity, surges=synchronous_volume(activity, names))
    return _ActivitySnapshot(
        frame, {} if MAINLAND.is_closed_day(day, datetime.now(SHANGHAI)) else lines
    )


def _activity_late(frame: EtfFrame, count: int) -> bool:
    return any(row.latest + 1 < count for row in frame.rows)


@router.get("/etf-activity")
async def etf_activity(trade_date: date) -> EtfFrame:
    now = datetime.now(SHANGHAI)
    if trade_date > now.date():
        raise HTTPException(status_code=404)
    count = MAINLAND.completed_count(trade_date, now)

    def lifetime(snapshot: _ActivitySnapshot) -> float:
        ttl = (
            ETF_RETRY.total_seconds()
            if _activity_late(snapshot.frame, count)
            else REVIEW_TTL
        )
        if count == MAINLAND_MINUTES:
            return ttl
        due = _next_etf_minute(now)
        return min(ttl, (due - datetime.now(SHANGHAI)).total_seconds())

    with upstream():
        snapshots = await asyncio.to_thread(
            _activity.get_many,
            [trade_date],
            lambda missing: {
                trade_date: _read_activity(trade_date, missing[trade_date])
            },
            ttl=lifetime,
        )
    return snapshots[trade_date].frame


def _next_etf_minute(now: datetime) -> datetime:
    """盘前和午休跳到下一场的首根收线，收盘后不再调用。"""
    start = next(
        session.start for session in MAINLAND.continuous if session.end > now.time()
    )
    return (
        max(
            now.replace(second=0, microsecond=0),
            datetime.combine(now.date(), start, SHANGHAI),
        )
        + MINUTE
    )


@dataclass(slots=True)
class _ActivityStream:
    day: date
    retry: bool = False
    delay: float | None = None

    async def poll(self) -> ServerSentEvent:
        try:
            rows = await etf_activity(self.day)
        except HTTPException as error:
            if error.status_code != 503:
                raise
            rows = None

        now = datetime.now(SHANGHAI)
        count = MAINLAND.completed_count(self.day, now)
        late = rows is None or _activity_late(rows, count)
        final = count == MAINLAND_MINUTES and (self.retry or not late)
        self.retry = late and not self.retry
        self.delay = None if final else self.next_delay(now)
        if rows is None:
            return ServerSentEvent(event="unavailable", data={"final": final})
        return ServerSentEvent(event="final" if final else "message", data=rows)

    def next_delay(self, now: datetime) -> float:
        """计算下一次读取前的等待秒数，正常轮询跳过竞价和午休，收到最终事件后停止调用。"""
        if self.retry:
            return ETF_RETRY.total_seconds()
        due = _next_etf_minute(now) + timedelta(seconds=ETF_PUBLISH_DELAY)
        return (due - now).total_seconds()


@router.get("/etf-activity/events", response_class=EventSourceResponse)
async def etf_events(trade_date: date) -> AsyncGenerator[ServerSentEvent]:
    require_session(trade_date)
    stream = _ActivityStream(trade_date)
    while market.snapshot.trade_date == trade_date:
        yield await stream.poll()
        if stream.delay is None:
            return
        await asyncio.sleep(stream.delay)
