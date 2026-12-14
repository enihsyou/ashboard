from collections.abc import Sequence
from datetime import date, datetime
from typing import cast

from eltdx import MacClient
from eltdx.mac.models import MacTickChart
from eltdx.models import TradePage
from eltdx.models.kline import KlineBar, KlineSeries

from ashboard.cache import CACHE_DIR, SnapshotCache
from ashboard.models import (
    MARKET_SCOPE,
    Breadth,
    Candle,
    Feed,
    MarketSnapshot,
    PricePoint,
    Quote,
    Turnover,
)
from ashboard.schedule import MAINLAND, SHANGHAI
from ashboard.sources.clients import request, tdx_client
from ashboard.sources.minute_bars import minute_price_point
from ashboard.sources.quotes import (
    DOMESTIC_INDEXES,
    SHANGHAI_INDEX,
    apply_shanghai_ticks,
    make_quote,
    read_shanghai_ticks,
)
from ashboard.sources.totals import (
    MARKET_INDEXES,
    breadth_points,
    sh_sz_bars,
    turnover_points,
)

DAYS = 50  # 25 visible sessions plus one screen for panning.
MINUTES = 240


def closed_days(bars: Sequence[KlineBar], now: datetime) -> list[date]:
    return [
        bar.time.date()
        for bar in bars
        if bar.time.date() < now.date()
        or (bar.time.date() == now.date() and now.time() >= MAINLAND[-1][1])
    ][-DAYS:]


def candles() -> list[Candle]:
    with tdx_client() as client:
        series = cast(
            KlineSeries,
            client.bars.get(SHANGHAI_INDEX, kind="index", period="day", count=DAYS + 1),
        )
    dates = set(closed_days(series.bars, datetime.now(SHANGHAI)))
    return [
        Candle(date=b.time.date(), open=b.open, high=b.high, low=b.low, close=b.close)
        for b in series.bars
        if b.time.date() in dates
    ]


def shanghai_ticks(day: date) -> MacTickChart:
    with MacClient(timeout=3) as mac:
        return read_shanghai_ticks(mac, day)


def trade_leading(day: date, points: list[PricePoint]) -> None:
    with tdx_client() as client:
        page = cast(TradePage, client.trades.all_history(SHANGHAI_INDEX, day))
    if (
        page.trading_date != day
        or not page.ticks
        or abs(page.ticks[-1].price - points[-1].price) >= 0.02
    ):
        return
    # For this index TDX stores the leading line in thousandths in order_count.
    # Keep the last observation in each minute, including session-end prints.
    values = {}
    for tick in page.ticks:
        if tick.order_count and tick.order_count > 0:
            minute = tick.time_minutes
            end = minute if minute in (690, 900) else minute + 1
            values[f"{end // 60:02}:{end % 60:02}"] = tick.order_count / 1000
    for point in points:
        if point.leading_value is None:
            point.leading_value = values.get(point.time)
            if point.time == "14:59" and point.leading_value is None:
                # No continuous trading during the closing auction.
                point.leading_value = values.get("14:58")


def enrich_shanghai(day: date, points: list[PricePoint]) -> None:
    # Once the session rolls over, only the live snapshot retains momentum.
    cached = SnapshotCache(CACHE_DIR).read_day("eltdx", day)
    if cached:
        quote = next((q for q in cached.indexes if q.symbol == SHANGHAI_INDEX), None)
        if (
            quote
            and quote.chart_feed
            and quote.chart_feed.as_of
            and quote.chart_feed.as_of.date() == day
        ):
            saved = {p.time: p for p in quote.points}
            for point in points:
                if old := saved.get(point.time):
                    point.leading_value = old.leading_value
                    point.momentum = old.momentum
            if all(
                p.leading_value is not None and p.momentum is not None for p in points
            ):
                return
    chart = request("Shanghai review", lambda: shanghai_ticks(day))
    # The MAC response omits the date and reports a more precise close.
    if chart and abs(chart.close - points[-1].price) < 0.02:
        apply_shanghai_ticks(points, chart, day)
    if any(point.leading_value is None for point in points):
        request("Shanghai historical trades", lambda: trade_leading(day, points))


def review(day: date) -> MarketSnapshot | None:
    symbols = [symbol for symbol, _, _ in DOMESTIC_INDEXES]
    with tdx_client() as client:
        daily = cast(
            dict[str, KlineSeries],
            client.bars.get(symbols, kind="index", period="day", count=DAYS + 2),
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
        start = max(0, len(dates) - index - 2) * MINUTES
        minutes = cast(
            dict[str, KlineSeries],
            client.bars.get(
                [*symbols, *MARKET_INDEXES],
                kind="index",
                period="1min",
                start=start,
                count=3 * MINUTES,
            ),
        )

    def session(symbol: str, target: date | None) -> list[KlineBar]:
        if target is None or symbol not in minutes:
            return []
        rows = [b for b in minutes[symbol].bars if b.time.date() == target]
        # A truncated session would understate cumulative turnover.
        return rows if len(rows) == MINUTES else []

    feed = Feed(status="closed")
    unavailable = Feed(status="unavailable")
    quotes = []
    for symbol, name, market in DOMESTIC_INDEXES:
        rows = session(symbol, day)
        closes = (
            {b.time.date(): b.close for b in daily[symbol].bars}
            if symbol in daily
            else {}
        )
        last = closes.get(day, rows[-1].close if rows else 0)
        quotes.append(
            make_quote(
                Quote,
                symbol,
                name,
                market,
                last=last,
                previous=closes.get(previous, 0) if previous else 0,
                feed=feed if last else unavailable,
                chart_state="ready" if rows else "failed",
                currency="CNY",
                points=[minute_price_point(b, amount=b.amount) for b in rows],
            )
        )
        if symbol == SHANGHAI_INDEX and rows:
            enrich_shanghai(day, quotes[-1].points)

    def market_session(target: date | None) -> list[KlineBar]:
        rows = sh_sz_bars(*(session(symbol, target) for symbol in MARKET_INDEXES))
        return rows if len(rows) == MINUTES else []

    market_bars = market_session(day)
    feed = Feed(status="closed", scope=MARKET_SCOPE)
    points = breadth_points(market_bars)
    if len(points) != MINUTES:
        points = []
    return MarketSnapshot(
        source="eltdx",
        generated_at=now,
        trade_date=day.isoformat(),
        phase="closed",
        indexes=quotes,
        breadth=Breadth(
            feed=feed if points else unavailable,
            points=points,
            points_state="ready" if points else "failed",
            up=points[-1].up if points else None,
            down=points[-1].down if points else None,
        ),
        turnover=Turnover(
            feed=feed if market_bars else unavailable,
            points=turnover_points(market_bars, market_session(previous))
            if market_bars
            else [],
        ),
    )
