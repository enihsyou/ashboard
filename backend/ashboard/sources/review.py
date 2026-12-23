import logging
from collections.abc import Sequence
from datetime import date, datetime
from typing import cast

from eltdx import TdxClient
from eltdx.models import TradePage
from eltdx.models.kline import KlineBar, KlineSeries

from ashboard.cache import CACHE_DIR, SnapshotCache, TurnoverCache
from ashboard.calendar import (
    CLOSING_AUCTION_GAP,
    LAST_CONTINUOUS_PRINT,
    MAINLAND,
    MAINLAND_MINUTES,
    SHANGHAI,
    trade_minute,
)
from ashboard.constants import (
    REVIEW_CLOSE_TOLERANCE,
    REVIEW_DAYS,
    REVIEW_LOOKBACK,
    REVIEW_SESSIONS,
)
from ashboard.history import HISTORY_DIR, Minutes
from ashboard.instruments import DOMESTIC_INDEXES, INDEXES, SHANGHAI_INDEX, make_quote
from ashboard.models import (
    MARKET_SCOPE,
    Breadth,
    Candle,
    Feed,
    Funding,
    MarketSnapshot,
    PricePoint,
    Quote,
    Turnover,
)
from ashboard.series import merge_minutes
from ashboard.sources.clients import market_pools, request
from ashboard.sources.eastmoney import read_daily_market_flow
from ashboard.sources.minute_bars import (
    minute_price_point,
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

log = logging.getLogger(__name__)


def closed_days(bars: Sequence[KlineBar], now: datetime) -> list[date]:
    return [
        bar.time.date() for bar in bars if MAINLAND.is_closed_day(bar.time.date(), now)
    ][-REVIEW_DAYS:]


def candles() -> list[Candle]:
    with market_pools.tdx.borrow() as client:
        series = cast(
            KlineSeries,
            client.bars.get(
                SHANGHAI_INDEX, kind="index", period="day", count=REVIEW_DAYS + 1
            ),
        )
    dates = set(closed_days(series.bars, datetime.now(SHANGHAI)))
    return [
        Candle(date=b.time.date(), open=b.open, high=b.high, low=b.low, close=b.close)
        for b in series.bars
        if b.time.date() in dates
    ]


def trade_leading(
    client: TdxClient, symbol: str, day: date, points: list[PricePoint]
) -> None:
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


def enrich_indexes(day: date, quotes: list[Quote]) -> None:
    # Archived charts may lack momentum. Retain each index's own live observations.
    cached = SnapshotCache(CACHE_DIR).read_day("eltdx", day)
    saved = (
        {
            quote.symbol: quote.points
            for quote in cached.indexes
            if quote.chart_feed
            and quote.chart_feed.as_of
            and quote.chart_feed.as_of.date() == day
        }
        if cached
        else {}
    )
    # Connect lazily so a cached session needs no extra network requests.
    with market_pools.mac.borrow() as mac, market_pools.tdx.borrow() as client:
        for quote in quotes:
            symbol, points = quote.symbol, quote.points
            previous = saved.get(symbol, [])
            if previous:
                # Keep the dated K bars authoritative; only enrich existing minutes.
                labels = {p.time for p in points}
                points = quote.points = merge_minutes(
                    (p for p in previous if p.time in labels), points
                )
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
                )


def review(day: date, turnovers: TurnoverCache) -> MarketSnapshot | None:
    symbols = DOMESTIC_INDEXES
    with market_pools.tdx.borrow() as client:
        daily = cast(
            dict[str, KlineSeries],
            client.bars.get(
                [*symbols, *BREADTH_INDEXES],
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
        minutes = cast(
            dict[str, KlineSeries],
            client.bars.get(
                [*symbols, *MARKET_INDEXES],
                kind="index",
                period="1min",
                start=start,
                count=REVIEW_SESSIONS * MAINLAND_MINUTES,
            ),
        )

    def session(symbol: str, target: date | None) -> list[KlineBar]:
        if target is None:
            return []
        if symbol not in minutes:
            log.warning("eltdx review %s missing minutes for %s", target, symbol)
            return []
        bars = minutes[symbol].bars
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

    feed = Feed(status="closed")
    unavailable = Feed(status="unavailable")
    quotes = []
    for symbol in DOMESTIC_INDEXES:
        rows = session(symbol, day)
        closes = (
            {b.time.date(): b.close for b in daily[symbol].bars}
            if symbol in daily
            else {}
        )
        last = closes.get(day, rows[-1].close if rows else None)
        quotes.append(
            make_quote(
                Quote,
                INDEXES[symbol],
                last=last,
                previous=closes.get(previous) if previous else None,
                feed=feed if last else unavailable,
                chart_state="ready" if rows else "failed",
                points=[minute_price_point(b, symbol, amount=b.amount) for b in rows],
            )
        )

    def market_session(target: date | None) -> list[KlineBar]:
        rows = sh_sz_bars(*(session(symbol, target) for symbol in MARKET_INDEXES))
        return rows if len(rows) == MAINLAND_MINUTES else []

    market_bars = market_session(day)
    daily_turnover = turnover_points(market_bars)
    turnovers.remember(day, daily_turnover)
    if previous:
        turnovers.remember(previous, turnover_points(market_session(previous)))
    feed = Feed(status="closed", scope=MARKET_SCOPE)
    points = breadth_points(market_bars)
    if len(points) != MAINLAND_MINUTES:
        points = []
    # TDX encodes unchanged issues in the daily low. High includes nonparticipants.
    counts = [
        b
        for symbol in BREADTH_INDEXES
        if symbol in daily
        for b in daily[symbol].bars
        if b.time.date() == day
    ]
    flat = (
        round(sum(b.low for b in counts))
        if len(counts) == len(BREADTH_INDEXES)
        else None
    )
    snapshot = MarketSnapshot(
        source="eltdx",
        generated_at=now,
        trade_date=day,
        previous_trade_date=previous,
        phase="closed",
        indexes=quotes,
        breadth=Breadth(
            feed=feed if points else unavailable,
            points=points,
            points_state="ready" if points else "failed",
            up=points[-1].up if points else None,
            down=points[-1].down if points else None,
            flat=flat if points else None,
        ),
        turnover=Turnover(
            feed=feed if market_bars else unavailable,
            points=daily_turnover,
        ),
    )
    Minutes.read(HISTORY_DIR / f"{day}.jsonl").restore(snapshot)
    if not snapshot.funding.points and (daily_flow := read_daily_market_flow(day, now)):
        snapshot.funding = Funding(
            feed=Feed(
                status="closed",
                scope=MARKET_SCOPE,
                as_of=datetime.combine(day, MAINLAND.close, SHANGHAI),
            ),
            source="东方财富",
            current=daily_flow,
        )
    enrich_indexes(day, [q for q in snapshot.indexes if q.symbol in symbols])
    return snapshot
