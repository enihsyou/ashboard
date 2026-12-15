from __future__ import annotations

from collections.abc import Sequence
from datetime import date, datetime, time, timedelta
from math import isfinite
from typing import cast
from zoneinfo import ZoneInfo

from eltdx import ExTdxClient, MacClient, TdxClient
from eltdx.ex.models import ExInstrumentBar
from eltdx.mac.models import MacTickChart
from eltdx.models import QuoteSnapshot
from eltdx.models.minute import MinuteSeries

from ashboard.models import Feed, PricePoint, Quote
from ashboard.schedule import HONG_KONG, quote_status
from ashboard.sources.clients import request
from ashboard.sources.minute_bars import (
    MinuteBars,
    minute_bar_count,
    minute_label,
    minute_price_point,
    session_price_bars,
)
from ashboard.sources.totals import market_feed

SHANGHAI_INDEX = "sh000001"
DOMESTIC_INDEXES = (
    (SHANGHAI_INDEX, "上证指数", "沪"),
    ("sz399001", "深证成指", "深"),
    ("sz399006", "创业板指", "深"),
    ("sh000688", "科创50", "沪"),
)
HK_INDEX = (27, "HZ5017", "恒生科技", "港", "HKD")


def read_minutes(client: TdxClient, symbol: str) -> MinuteSeries | None:
    return request(symbol, lambda: cast(MinuteSeries, client.minutes.today(symbol)))


def index_code(symbol: str) -> tuple[int, str]:
    return (1 if symbol.startswith("sh") else 0, symbol[2:])


def read_index_ticks(mac: MacClient, symbol: str, session: date) -> MacTickChart:
    return mac.get_tick_chart(*index_code(symbol), date=int(session.strftime("%Y%m%d")))


def price_points(data: MinuteSeries | None) -> list[PricePoint]:
    if data is None:
        return []
    return [
        PricePoint(time=point.time_label, price=point.price)
        for point in data.points
        if isfinite(point.price) and point.price > 0
    ]


def make_quote[T: Quote](
    quote_type: type[T],
    symbol: str,
    name: str,
    market: str,
    *,
    currency: str,
    last: float,
    previous: float,
    points: list[PricePoint],
    feed: Feed,
    **kwargs,
) -> T:
    has_last = isfinite(last) and last > 0
    has_previous = isfinite(previous) and previous > 0
    change = last - previous if has_last and has_previous else None
    return quote_type(
        symbol=symbol,
        name=name,
        market=market,
        currency=currency,
        price=last if has_last else None,
        previous_close=previous if has_previous else None,
        change=change,
        change_pct=change / previous * 100 if change is not None else None,
        feed=feed,
        points=points,
        **kwargs,
    )


def read_snapshots(
    client: TdxClient, symbols: Sequence[str], label: str
) -> Sequence[QuoteSnapshot]:
    rows = request(
        label, lambda: client.quotes.get_snapshots(symbols, on_missing="skip")
    )
    return cast(Sequence[QuoteSnapshot], rows or ())


def quote_from_snapshot[T: Quote](
    quote_type: type[T],
    row: QuoteSnapshot,
    name: str,
    market: str,
    feed: Feed,
    *,
    last: float | None = None,
    **kwargs,
) -> T:
    return make_quote(
        quote_type,
        row.full_code,
        name,
        market,
        last=row.last_price if last is None else last,
        previous=row.pre_close_price,
        points=[],
        currency="CNY",
        feed=feed,
        **kwargs,
    )


def domestic_quotes(client: TdxClient, feed: Feed) -> list[Quote]:
    codes = [symbol for symbol, _, _ in DOMESTIC_INDEXES]
    rows = read_snapshots(client, codes, "index quotes")
    by_code = {row.full_code: row for row in rows}
    return [
        # Shenzhen index snapshots can report zero until the opening match.
        quote_from_snapshot(
            Quote, row, name, market, feed, last=row.last_price or row.pre_close_price
        )
        for symbol, name, market in DOMESTIC_INDEXES
        if (row := by_code.get(symbol)) is not None
    ]


def intraday_feed(
    now: datetime, session: date | None, points: list[PricePoint], *, loaded: bool
) -> Feed:
    if not loaded:
        return Feed(status="unavailable")
    observed = (
        datetime.combine(session, time.fromisoformat(points[-1].time), now.tzinfo)
        if session is not None and points
        else None
    )
    return market_feed(now, observed)


def apply_index_ticks(points: list[PricePoint], chart: MacTickChart) -> None:
    # MAC timestamps denote minute starts. Mainland K bars use minute ends.
    ticks = {
        minute_label(tick.time.hour * 60 + tick.time.minute + 1): tick
        for tick in chart.charts
    }
    # Archived MAC charts use zero throughout the day for missing momentum.
    has_momentum = any(isfinite(t.momentum) and t.momentum for t in ticks.values())
    for point in points:
        tick = ticks.get(point.time)
        if tick is None:
            continue
        if point.leading_value is None and isfinite(tick.avg) and tick.avg > 0:
            point.leading_value = tick.avg
        if has_momentum and isfinite(tick.momentum):
            point.momentum = tick.momentum


def domestic_charts(
    client: TdxClient, mac: MacClient, now: datetime, minute_bars: MinuteBars
) -> list[Quote]:
    indexes: list[Quote] = []
    for symbol, name, market in DOMESTIC_INDEXES:
        bars = request(
            symbol,
            lambda symbol=symbol: minute_bars.read(client, symbol, count=240),
        )
        points: list[PricePoint] = []
        session = None
        loaded = bars is not None
        if bars:
            session = bars[-1].time.date()
            # For these indices TDX's minute volume is a scaled turnover field.
            points = [
                minute_price_point(
                    bar,
                    amount=bar.amount
                    if isfinite(bar.amount) and bar.amount >= 0
                    else None,
                )
                for bar in session_price_bars(bars, session)
            ]
        if symbol == SHANGHAI_INDEX or not points:
            minutes = read_minutes(client, symbol)
            loaded = loaded or minutes is not None
            if not points:
                points = price_points(minutes)
                session = minutes.trading_date if minutes is not None else None
            if symbol == SHANGHAI_INDEX and minutes is not None:
                # The index uses the protocol's average-price field for 上证领先.
                leading = {
                    minute.time_label: minute.avg_price
                    for minute in minutes.points
                    if minute.avg_price is not None
                    and isfinite(minute.avg_price)
                    and minute.avg_price > 0
                }
                for point in points:
                    point.leading_value = leading.get(point.time)
        if points and session is not None:
            chart = request(
                f"{symbol} intraday momentum",
                lambda symbol=symbol, session=session: read_index_ticks(
                    mac, symbol, session
                ),
            )
            if chart is not None:
                apply_index_ticks(points, chart)
        indexes.append(
            Quote(
                symbol=symbol,
                name=name,
                market=market,
                currency="CNY",
                points=points,
                chart_state="ready" if loaded else "failed",
                chart_feed=intraday_feed(now, session, points, loaded=loaded),
            )
        )
    return indexes


def unavailable_quote(
    instrument: tuple[int, str, str, str, str], *, failed: bool
) -> Quote:
    _, symbol, name, market, currency = instrument
    return Quote(
        symbol=symbol,
        name=name,
        market=market,
        currency=currency,
        chart_state="failed" if failed else "ready",
        feed=Feed(status="unavailable" if failed else "partial"),
    )


def hang_seng_tech(
    client: ExTdxClient, cached: dict[datetime, ExInstrumentBar]
) -> Quote:
    venue, symbol, name, market, currency = HK_INDEX
    quote = request(symbol, lambda: client.get_instrument_quote(venue, symbol))
    if quote is None or not isfinite(quote.price) or quote.price <= 0:
        return unavailable_quote(HK_INDEX, failed=quote is None)

    zone = ZoneInfo("Asia/Hong_Kong")
    now = datetime.now(zone)
    count = minute_bar_count(max(cached), now, 330, HONG_KONG) if cached else 330
    bars = request(
        f"{symbol} minute bars",
        lambda: client.get_instrument_bars(7, venue, symbol, count=count),
    )
    minute = now.replace(second=0, microsecond=0)
    # EX can append an empty bar for the next session before that session opens.
    dated_bars = [
        (datetime(bar.year, bar.month, bar.day, bar.hour, bar.minute, tzinfo=zone), bar)
        for bar in bars or []
        if isfinite(bar.close) and bar.close > 0 and (bar.trade > 0 or bar.amount > 0)
    ]
    cached.update(
        (stamp, bar)
        for stamp, bar in dated_bars
        if stamp <= minute + timedelta(minutes=1)
    )
    if cached:
        session = max(cached).date()
        dated_bars = sorted(
            (stamp, bar) for stamp, bar in cached.items() if stamp.date() == session
        )
        cached.clear()
        cached.update(dated_bars)
    feed = Feed(status="partial")
    points: list[PricePoint] = []
    if dated_bars:
        last_time, last = dated_bars[-1]
        as_of = min(last_time, minute)
        feed.as_of = as_of
        # The snapshot has no clock. The minute bar can timestamp it when their
        # prices agree, allowing for an update between the two requests.
        price = round(quote.price, 2)
        if round(last.low, 2) <= price <= round(last.high, 2):
            feed.status = quote_status(now, as_of, HONG_KONG)

        # EX bar amounts are in HKD millions.
        points = [
            PricePoint(
                time=stamp.strftime("%H:%M"),
                price=bar.close,
                amount=bar.amount * 1_000_000
                if isfinite(bar.amount) and bar.amount >= 0
                else None,
            )
            for stamp, bar in dated_bars
        ]

    return make_quote(
        Quote,
        symbol,
        name,
        market,
        last=quote.price,
        previous=quote.pre_close,
        points=points,
        chart_state="failed" if bars is None else "ready",
        currency=currency,
        feed=feed,
    )


def actual_turnover(lots: float, free_float: float | None) -> float | None:
    return lots * 10_000 / free_float if free_float and isfinite(lots) else None
