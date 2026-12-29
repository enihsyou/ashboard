import logging
from collections.abc import Sequence
from datetime import date, datetime, time
from math import isfinite
from typing import cast

from eltdx import ExTdxClient, MacClient, TdxClient
from eltdx.ex.models import ExInstrumentBar
from eltdx.exceptions import ProtocolError
from eltdx.mac.bitmap import FieldBit
from eltdx.mac.models import MacTickChart
from eltdx.models import QuoteSnapshot
from eltdx.models.minute import MinuteSeries

from ashboard.calendar import (
    HONG_KONG,
    MAINLAND_MINUTES,
    SHANGHAI,
    mainland_label,
    minute_bar_count,
    minute_of_day,
    quote_status,
    trade_minute,
)
from ashboard.constants import MINUTE
from ashboard.instruments import (
    DOMESTIC_INDEXES,
    HK_INDEX,
    INDEXES,
    MARKET_PREFIXES,
    SHANGHAI_INDEX,
    Instrument,
    make_quote,
    price_decimals,
)
from ashboard.models import Feed, IndexFunding, IndexRead, PricePoint, Quote
from ashboard.series import coalesce_series
from ashboard.sources.clients import finite_metric, request
from ashboard.sources.minute_bars import (
    MinuteBars,
    minute_price_point,
    session_price_bars,
)
from ashboard.sources.totals import market_feed

log = logging.getLogger(__name__)

HK_VENUE = 27


def read_minutes(client: TdxClient, symbol: str) -> MinuteSeries | None:
    return request(
        symbol, lambda: cast(MinuteSeries, client.minutes.today(symbol)), source="tdx"
    )


def index_code(symbol: str) -> tuple[int, str]:
    return (1 if symbol.startswith("sh") else 0, symbol[2:])


def read_index_ticks(mac: MacClient, symbol: str, session: date) -> MacTickChart | None:
    market, code = index_code(symbol)
    chart = mac.get_tick_chart(market, code, date=int(session.strftime("%Y%m%d")))
    if chart is not None and (chart.market, chart.code) != (market, code):
        request("close", mac.close)
        raise ProtocolError(
            f"MAC tick_chart symbol mismatch: expected={(market, code)}, actual={(chart.market, chart.code)}"
        )
    return chart


def price_points(data: MinuteSeries | None, symbol: str) -> list[PricePoint]:
    if data is None:
        return []
    result = []
    for point in data.points:
        if not isfinite(point.price) or point.price <= 0:
            log.warning(
                "eltdx %s %s invalid price=%s", symbol, point.time_label, point.price
            )
            continue
        if label := mainland_label(point.time_label):
            result.append(PricePoint(time=label, price=point.price))
    return coalesce_series(result, key=lambda p: p.time)


def read_snapshots(
    client: TdxClient, symbols: Sequence[str], label: str
) -> Sequence[QuoteSnapshot]:
    rows = request(
        label,
        lambda: cast(
            Sequence[QuoteSnapshot],
            client.quotes.get_snapshots(symbols, on_missing="skip"),
        ),
        source="tdx",
    )
    if rows is not None and len(rows) < len(symbols):
        missing = set(symbols).difference(row.full_code for row in rows)
        log.warning("eltdx %s missing quotes for %s", label, sorted(missing))
    return rows or ()


def quote_from_snapshot[T: Quote](
    quote_type: type[T],
    row: QuoteSnapshot,
    instrument: Instrument,
    feed: Feed,
    *,
    last: float | None = None,
    **kwargs,
) -> T:
    return make_quote(
        quote_type,
        instrument,
        last=row.last_price if last is None else last,
        previous=row.pre_close_price,
        feed=feed,
        **kwargs,
    )


def index_funding(client: MacClient) -> dict[str, IndexFunding]:
    fields = [FieldBit.MAIN_NET_AMOUNT, FieldBit.MAIN_BUY_NET_AMOUNT]
    codes = [index_code(symbol) for symbol in DOMESTIC_INDEXES]
    quotes = request(
        "index funding",
        lambda: client.get_stock_quotes(codes, fields=fields),
    )
    if not quotes:
        return {}
    expected = set(codes)
    if any((row.market, row.code) not in expected for row in quotes):
        log.warning(
            "eltdx index funding symbol mismatch: %s",
            [(row.market, row.code) for row in quotes],
        )
        request("close", client.close)
        return {}
    return {
        MARKET_PREFIXES[row.market] + row.code: IndexFunding(
            main_net=finite_metric(
                row.code,
                FieldBit.MAIN_NET_AMOUNT.field_name,
                row.fields.get(FieldBit.MAIN_NET_AMOUNT.field_name),
            ),
            main_buy_net=finite_metric(
                row.code,
                FieldBit.MAIN_BUY_NET_AMOUNT.field_name,
                row.fields.get(FieldBit.MAIN_BUY_NET_AMOUNT.field_name),
            ),
        )
        for row in quotes
    }


def domestic_quotes(client: TdxClient, feed: Feed) -> list[Quote]:
    rows = read_snapshots(client, DOMESTIC_INDEXES, "index quotes")
    by_code = {row.full_code: row for row in rows}
    return [
        # Shenzhen index snapshots can report zero until the opening match.
        quote_from_snapshot(
            Quote,
            row,
            INDEXES[symbol],
            feed,
            last=row.last_price or row.pre_close_price,
        )
        for symbol in DOMESTIC_INDEXES
        if (row := by_code.get(symbol)) is not None
    ]


def intraday_feed(
    now: datetime, session: date | None, points: list[PricePoint], *, loaded: bool
) -> Feed:
    if not loaded:
        return Feed(state="unavailable")
    observed = (
        datetime.combine(session, time.fromisoformat(points[-1].time), now.tzinfo)
        if session is not None and points
        else None
    )
    return market_feed(now, observed)


def apply_index_ticks(points: list[PricePoint], chart: MacTickChart) -> None:
    # MAC timestamps denote minute starts. Mainland K bars use minute ends.
    ticks = {
        label: tick
        for tick in chart.charts
        if (label := trade_minute(minute_of_day(tick.time)))
    }
    # Archived MAC charts use zero throughout the day for missing momentum.
    has_momentum = any(isfinite(t.momentum) and t.momentum for t in ticks.values())
    for point in points:
        tick = ticks.get(point.time)
        if tick is None:
            continue
        if point.leading_value is None and isfinite(tick.avg) and tick.avg > 0:
            point.leading_value = tick.avg
        if point.momentum is None and has_momentum and isfinite(tick.momentum):
            point.momentum = tick.momentum


def domestic_charts(
    client: TdxClient, mac: MacClient, now: datetime, minute_bars: MinuteBars
) -> list[IndexRead]:
    indexes: list[IndexRead] = []
    for symbol in DOMESTIC_INDEXES:
        bars = request(
            symbol,
            lambda symbol=symbol: minute_bars.read(
                client, symbol, count=MAINLAND_MINUTES
            ),
            source="tdx",
        )
        points: list[PricePoint] = []
        session = None
        loaded = bars is not None
        if bars:
            session = bars[-1].time.date()
            # For these indices TDX's minute volume is a scaled turnover field.
            points = [
                minute_price_point(bar, symbol, amount=bar.amount)
                for bar in session_price_bars(bars, session, symbol)
            ]
        if symbol == SHANGHAI_INDEX or not points:
            minutes = read_minutes(client, symbol)
            loaded = loaded or minutes is not None
            if not points:
                points = price_points(minutes, symbol)
                session = minutes.trading_date if minutes is not None else None
            if symbol == SHANGHAI_INDEX and minutes is not None:
                # The index uses the protocol's average-price field for 上证领先.
                leading = {
                    label: minute.avg_price
                    for minute in minutes.points
                    if (label := mainland_label(minute.time_label))
                    and minute.avg_price is not None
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
            make_quote(
                IndexRead,
                INDEXES[symbol],
                points=points,
                chart_state="ready" if loaded else "failed",
                chart_feed=intraday_feed(now, session, points, loaded=loaded),
            )
        )
    return indexes


def hang_seng_tech(
    client: ExTdxClient, cached: dict[datetime, ExInstrumentBar]
) -> IndexRead:
    symbol = HK_INDEX.symbol
    quote = request(
        symbol, lambda: client.get_instrument_quote(HK_VENUE, symbol), source="ex"
    )
    if quote is None or not isfinite(quote.price) or quote.price <= 0:
        if quote is not None:
            log.warning("eltdx %s invalid price=%s", symbol, quote.price)
        return make_quote(
            IndexRead,
            HK_INDEX,
            chart_state="failed" if quote is None else "ready",
            feed=Feed(state="unavailable" if quote is None else "partial"),
        )

    now = datetime.now(SHANGHAI)
    count = (
        minute_bar_count(max(cached), now, HONG_KONG.duration, HONG_KONG)
        if cached
        else HONG_KONG.duration
    )
    bars = request(
        f"{symbol} minute bars",
        lambda: client.get_instrument_bars(7, HK_VENUE, symbol, count=count),
        source="ex",
    )
    minute = now.replace(second=0, microsecond=0)
    # EX can append an empty bar for the next session before that session opens.
    for bar in bars or []:
        if not (
            isfinite(bar.close) and bar.close > 0 and (bar.trade > 0 or bar.amount > 0)
        ):
            continue
        stamp = datetime(
            bar.year, bar.month, bar.day, bar.hour, bar.minute, tzinfo=SHANGHAI
        )
        if stamp <= minute + MINUTE and HONG_KONG.contains_minute(stamp):
            cached[stamp] = bar
    dated_bars = []
    if cached:
        session = max(cached).date()
        dated_bars = sorted(
            (stamp, bar) for stamp, bar in cached.items() if stamp.date() == session
        )
        cached.clear()
        cached.update(dated_bars)
    feed = Feed(state="partial")
    points: list[PricePoint] = []
    if dated_bars:
        last_time, last = dated_bars[-1]
        as_of = min(last_time, minute)
        feed.as_of = as_of
        # The snapshot has no clock. The minute bar can timestamp it when their
        # prices agree, allowing for an update between the two requests.
        decimals = price_decimals(HK_INDEX.kind)
        price = round(quote.price, decimals)
        if round(last.low, decimals) <= price <= round(last.high, decimals):
            feed.state = quote_status(now, as_of, HONG_KONG)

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
        IndexRead,
        HK_INDEX,
        last=quote.price,
        previous=quote.pre_close,
        points=points,
        chart_state="failed" if bars is None else "ready",
        feed=feed,
    )
