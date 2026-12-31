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
    MINUTE,
    QUOTE_DELAY,
    SHANGHAI,
    minute_of_day,
    session_changes,
)
from ashboard.instruments import INDEXES, security
from ashboard.intraday import MARKET_SERIES, series_delta
from ashboard.metrics import SeriesBatch, cache_lookup, series_batch, series_response
from ashboard.models import (
    AnomalyPage,
    BreadthDistribution,
    EtfActivity,
    EtfFrame,
    EtfSeries,
    IndexMeta,
    MarketMeta,
    PriceSeries,
    SecurityRef,
    Series,
    TurnoverSeries,
)
from ashboard.sources.etf import (
    ETF_COMPLETE_TTL,
    ETF_RETRY,
    broad_etfs,
    etf_days,
    synchronous_volume,
    volume_hits,
)
from ashboard.sources.unusual import MAX_OFFSET

CLOSING_AUCTION_MINUTES = 3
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
        quote_delay_ms=int(QUOTE_DELAY.total_seconds() * 1000),
        indexes=[
            IndexMeta.model_validate(item, from_attributes=True)
            for item in INDEXES.values()
        ],
    )


async def market_line(key: str, day: date) -> Series | None:
    """按各市场当前交易日取分时，成交额另支持上一交易日对比。"""
    current = market.series.rows.get(key)
    if current and current.trade_date == day:
        return current
    if day == market.snapshot.trade_date:
        return None
    if key != "turnover" or day != market.snapshot.previous_trade_date:
        raise HTTPException(status_code=404)
    async with turnover_lock:
        points = await asyncio.to_thread(source.queries.read_turnover, day)
    return TurnoverSeries(trade_date=day, points=available(points))


async def security_lines(
    day: date, codes: list[str], batch: SeriesBatch
) -> dict[str, Series]:
    """从行情池读取当前交易日的股票和 ETF 分时。"""
    require_session(day)
    result: dict[str, Series] = {}
    etfs: list[str] = []
    for key in codes:
        if security(key, key).kind == "etf":
            etfs.append(key)
            continue
        stock = source.queries.series.get(key)
        with batch.stock():
            points = available(await stock.minutes(day))
        quote = market.snapshot.stocks.get(key)
        result[key] = PriceSeries(
            symbol=key,
            trade_date=day,
            points=points,
            previous_close=quote.previous_close if quote else None,
        )
    if etfs:
        with upstream():
            result.update(await asyncio.to_thread(etf_days, day, etfs))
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
) -> dict[str, Series]:
    response.headers["Cache-Control"] = "no-store"
    codes = symbols.split(",")
    previous = dict(zip(codes, cursors.split(","), strict=False))
    requested = dict.fromkeys(codes)
    securities = [key for key in requested if key not in MARKET_SERIES]
    for key in securities:
        require_symbol(key)
    with series_batch(len(requested)) as batch:
        rows = await security_lines(trade_date, securities, batch) if securities else {}
        result: dict[str, Series] = {}
        for key in requested:
            line = (
                rows.get(key)
                if key in securities
                else await market_line(key, trade_date)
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


# Subscribers share the same computation, including the initial intraday backfill.
@dataclass(slots=True)
class _ActivitySnapshot:
    frame: EtfFrame
    lines: dict[str, EtfSeries]


_activity = SingleFlightCache[date, _ActivitySnapshot]("etf_activity", 1)


def _read_activity(
    day: date, previous: _ActivitySnapshot | None = None
) -> _ActivitySnapshot:
    names = broad_etfs(day)
    lines = etf_days(day, list(names))
    if names and not lines:
        raise ValueError(f"No ETF minutes for {day}")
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


async def etf_activity(trade_date: date) -> EtfFrame:
    now = datetime.now(SHANGHAI)
    if trade_date > now.date():
        raise HTTPException(status_code=404)
    count = MAINLAND.completed_count(trade_date, now)

    def lifetime(snapshot: _ActivitySnapshot) -> float:
        ttl = (
            ETF_RETRY.total_seconds()
            if _activity_late(snapshot.frame, count)
            else ETF_COMPLETE_TTL.total_seconds()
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
