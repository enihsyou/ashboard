import logging
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, time
from typing import cast

from eltdx import TdxClient
from eltdx.models import TradePage
from eltdx.models.kline import KlineBar, KlineSeries

from ashboard.calendar import (
    CLOSING_AUCTION_GAP,
    LAST_CONTINUOUS_PRINT,
    MAINLAND,
    MAINLAND_MINUTES,
    OPENING_TIME,
    SHANGHAI,
    trade_minute,
)
from ashboard.constants import REVIEW_DAYS
from ashboard.history import DaySeriesLog
from ashboard.incremental import IncrementalEngine
from ashboard.instruments import DOMESTIC_INDEXES, INDEXES, SHANGHAI_INDEX, make_quote
from ashboard.intraday import SeriesStore
from ashboard.metrics import upstream, upstream_op
from ashboard.models import (
    BreadthCounts,
    BreadthSeries,
    Feed,
    Funding,
    FundingSeries,
    FundingState,
    IndexPricePoint,
    IndexPriceSeries,
    IndexRead,
    MarketState,
    Observation,
    OverseasPriceSeries,
    Quote,
    Series,
    Turnover,
)
from ashboard.series import merge_minutes
from ashboard.sources.clients import market_pools, request
from ashboard.sources.eastmoney import read_daily_market_flow
from ashboard.sources.minute_bars import (
    minute_price_points,
    normalized_bars,
    session_price_bars,
)
from ashboard.sources.quotes import (
    apply_index_ticks,
    read_index_ticks,
)
from ashboard.sources.totals import (
    BREADTH_INDEXES,
    MARKET_INDEXES,
    breadth_points,
    sh_sz_bars,
    turnover_points,
)

REVIEW_LOOKBACK = REVIEW_DAYS + 2  # Include the previous close and a partial day.
REVIEW_SESSIONS = 3  # Requested day, previous day and a possibly partial session.
REVIEW_CLOSE_TOLERANCE = 0.02

log = logging.getLogger(__name__)


def closed_days(bars: Sequence[KlineBar], now: datetime) -> list[date]:
    """从日线中选取已收盘的日期，当天须等到内地收盘才可复盘。"""
    return [
        bar.time.date() for bar in bars if MAINLAND.is_closed_day(bar.time.date(), now)
    ][-REVIEW_DAYS:]


def trade_leading(
    client: TdxClient, symbol: str, day: date, points: list[IndexPricePoint]
) -> None:
    """用历史成交就地补齐领先值，要求分时非空且末价与成交记录吻合。"""
    page = cast(TradePage, client.trades.all_history(symbol, day))
    if (
        page.trading_date != day
        or not page.ticks
        or abs(page.ticks[-1].price - points[-1].price) >= REVIEW_CLOSE_TOLERANCE
    ):
        return
    # For these indexes TDX stores the leading line in thousandths in order_count.
    # Keep the last observation in each minute, including session-end prints.
    values = {}
    for tick in page.ticks:
        if tick.order_count and tick.order_count > 0:
            if label := trade_minute(tick.time_minutes):
                values[label] = tick.order_count / 1000
    for point in points:
        if point.leading_value is None:
            point.leading_value = values.get(point.time)
            if point.time == CLOSING_AUCTION_GAP and point.leading_value is None:
                # No continuous trading during the closing auction.
                point.leading_value = values.get(LAST_CONTINUOUS_PRINT)


def enrich_indexes(
    day: date, quotes: list[IndexRead[IndexPricePoint]], saved: dict[str, Series]
) -> None:
    """按归档和逐笔数据就地补齐指数指标，只更新日内已有的分钟点。"""
    # Connect lazily so a cached session needs no extra network requests.
    with market_pools.mac.borrow() as mac, market_pools.tdx.borrow() as client:
        for read in quotes:
            symbol, points = read.quote.symbol, read.points
            line = saved.get(symbol)
            previous = line.points if isinstance(line, IndexPriceSeries) else []
            if previous:
                # Keep the dated K bars authoritative; only enrich existing minutes.
                labels = {p.time for p in points}
                points = read.points = merge_minutes(
                    (p for p in previous if p.time in labels), points
                )
            points = [p for p in points if p.time != OPENING_TIME]
            if all(
                p.leading_value is not None and p.momentum is not None for p in points
            ):
                continue
            chart = request(
                f"{symbol} review",
                lambda symbol=symbol: read_index_ticks(mac, symbol, day),
            )
            # MAC omits the date and reports a more precise close.
            if chart and abs(chart.close - points[-1].price) < REVIEW_CLOSE_TOLERANCE:
                apply_index_ticks(points, chart)
            if any(point.leading_value is None for point in points):
                request(
                    f"{symbol} historical trades",
                    lambda symbol=symbol, points=points: trade_leading(
                        client, symbol, day, points
                    ),
                    source="tdx_trades",
                )


@dataclass(slots=True)
class _ReviewBars:
    day: date
    previous: date | None
    now: datetime
    daily: dict[str, KlineSeries]
    minutes: dict[str, KlineSeries]

    def session(self, symbol: str, target: date) -> list[KlineBar]:
        if symbol not in self.minutes:
            log.warning("eltdx review %s missing minutes for %s", target, symbol)
            return []
        bars = self.minutes[symbol].bars
        rows = normalized_bars(
            session_price_bars(bars, target, symbol)
            if symbol in DOMESTIC_INDEXES
            else (b for b in bars if b.time.date() == target)
        )
        # A truncated session would understate cumulative turnover.
        if len(rows) != MAINLAND_MINUTES:
            log.warning(
                "eltdx review %s %s incomplete: %d minutes", target, symbol, len(rows)
            )
            return []
        return rows

    def market_session(self, target: date) -> list[KlineBar]:
        rows = sh_sz_bars(*(self.session(symbol, target) for symbol in MARKET_INDEXES))
        return rows if len(rows) == MAINLAND_MINUTES else []

    def indexes(self, saved: dict[str, Series]) -> list[IndexRead]:
        feed = Feed(state="closed")
        unavailable = Feed(state="unavailable")
        charts = []
        for symbol in DOMESTIC_INDEXES:
            rows = self.session(symbol, self.day)
            closes = (
                {b.time.date(): b.close for b in self.daily[symbol].bars}
                if symbol in self.daily
                else {}
            )
            last = closes.get(self.day, rows[-1].close if rows else None)
            charts.append(
                IndexRead(
                    quote=make_quote(
                        Quote,
                        INDEXES[symbol],
                        last=last,
                        previous=closes.get(self.previous) if self.previous else None,
                        feed=feed if last else unavailable,
                    ),
                    chart_state="ready" if rows else "failed",
                    points=minute_price_points(rows, symbol, IndexPricePoint),
                )
            )

        enrich_indexes(self.day, charts, saved)
        for key, line in saved.items():
            if (
                key in INDEXES
                and key not in DOMESTIC_INDEXES
                and isinstance(line, OverseasPriceSeries)
                and line.points
            ):
                stamp = datetime.combine(
                    self.day, time.fromisoformat(line.points[-1].time), SHANGHAI
                )
                charts.append(
                    IndexRead(
                        quote=make_quote(
                            Quote,
                            INDEXES[key],
                            last=line.points[-1].price,
                            previous=line.previous_close,
                            feed=Feed(state="closed", as_of=stamp),
                        ),
                        points=line.points,
                        chart_state="ready",
                    )
                )
        return charts

    def unchanged_count(self) -> int | None:
        # TDX encodes unchanged issues in the daily low. High includes nonparticipants.
        lows = [
            bar.low
            for symbol in BREADTH_INDEXES
            if (series := self.daily.get(symbol)) is not None
            for bar in series.bars
            if bar.time.date() == self.day
        ]
        return round(sum(lows)) if len(lows) == len(BREADTH_INDEXES) else None

    def observation(self, archive: DaySeriesLog) -> Observation:
        day = self.day
        market_bars = self.market_session(day)
        turnover = turnover_points(market_bars)
        archive.remember(day, turnover)
        if previous := self.previous:
            archive.remember(previous, turnover_points(self.market_session(previous)))

        saved = archive.read(day)
        charts = self.indexes(saved)
        unavailable = Feed(state="unavailable")
        feed = Feed(state="closed")
        points = breadth_points(market_bars)
        if len(points) != MAINLAND_MINUTES:
            points = []
        saved_breadth = saved.get("breadth")
        if points and isinstance(saved_breadth, BreadthSeries):
            points = merge_minutes(saved_breadth.points, points)
        return Observation(
            trade_date=day,
            previous_trade_date=self.previous,
            phase="closed",
            charts=charts,
            quotes=[q.quote for q in charts if q.quote.symbol in DOMESTIC_INDEXES],
            funding=_funding(day, self.now, saved.get("funding")),
            breadth=BreadthCounts(
                feed=feed if points else unavailable,
                movers=points[-1].movers if points else None,
                limits=points[-1].limits if points else None,
                flat=self.unchanged_count() if points else None,
            ),
            breadth_points=points,
            breadth_state="ready" if points else "failed",
            turnover=Turnover(
                feed=feed if market_bars else unavailable, points=turnover
            ),
        )


def _funding(day: date, now: datetime, archived: Series | None) -> Funding | None:
    points = archived.points if isinstance(archived, FundingSeries) else []
    # The final minute is cumulative, even if earlier samples are missing.
    close = MAINLAND.close
    if points and time.fromisoformat(points[-1].time) == close:
        current = points[-1].market
    else:
        current = read_daily_market_flow(day, now)
    if current is None:
        if not points:
            return None
        close = time.fromisoformat(points[-1].time)
    return Funding(
        state=FundingState(
            feed=Feed(
                state="closed" if current else "partial",
                as_of=datetime.combine(day, close, SHANGHAI),
            ),
            current=current,
        ),
        points=points,
    )


def _read_bars(day: date) -> _ReviewBars | None:
    with market_pools.tdx.borrow() as client:
        with upstream("tdx"):
            daily = cast(
                dict[str, KlineSeries],
                client.bars.get(
                    [*DOMESTIC_INDEXES, *BREADTH_INDEXES],
                    kind="index",
                    period="day",
                    count=REVIEW_LOOKBACK,
                ),
            )
        bars = daily[SHANGHAI_INDEX].bars
        now = datetime.now(SHANGHAI)
        if day not in closed_days(bars, now):
            return None
        dates = [bar.time.date() for bar in bars]
        index = dates.index(day)
        previous = dates[index - 1] if index else None
        # The newest session may still be trading. Allow one extra session
        # in the window and identify both days by date, never by position.
        start = max(0, len(dates) - index - 2) * MAINLAND_MINUTES
        with upstream("tdx"):
            minutes = cast(
                dict[str, KlineSeries],
                client.bars.get(
                    [*DOMESTIC_INDEXES, *MARKET_INDEXES],
                    kind="index",
                    period="1min",
                    start=start,
                    count=REVIEW_SESSIONS * MAINLAND_MINUTES,
                ),
            )

    return _ReviewBars(day, previous, now, daily, minutes)


@upstream_op("review")
def review(day: date, archive: DaySeriesLog) -> tuple[MarketState, SeriesStore] | None:
    """为已收盘日期重建独立快照和分时缓存，不改动实时行情。"""
    if (bars := _read_bars(day)) is None:
        return None
    engine = IncrementalEngine(
        MarketState(source="eltdx", generated_at=bars.now), SeriesStore()
    )
    engine.apply(bars.observation(archive), bars.now)
    return engine.state, engine.series
