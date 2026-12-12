from __future__ import annotations

import logging
from collections.abc import Callable, Sequence
from datetime import date, datetime, time, timedelta
from io import BytesIO
from math import isfinite
from typing import TypeVar, cast
from zipfile import BadZipFile, ZipFile
from zoneinfo import ZoneInfo

from eltdx import ExTdxClient, MacClient, TdxClient
from eltdx.ex.models import ExInstrumentBar
from eltdx.exceptions import EltdxError, ResourceFormatError
from eltdx.mac.bitmap import FieldBit, PresetField
from eltdx.mac.enums import Category, SortOrder, SortType
from eltdx.mac.models import MacQuoteField, MacTickChart
from eltdx.models import QuoteSnapshot
from eltdx.models.minute import MinuteSeries

from ashboard.models import Feed, PricePoint, Quote, Rankings
from ashboard.schedule import HONG_KONG, market_schedule
from ashboard.sources.minute_bars import MinuteBars, minute_bar_count
from ashboard.sources.totals import MAINLAND_MARKETS, MARKET_PREFIXES, market_feed

log = logging.getLogger(__name__)
T = TypeVar("T")
SHANGHAI_INDEX = "sh000001"
DOMESTIC_INDEXES = (
    (SHANGHAI_INDEX, "上证指数", "沪"),
    ("sz399001", "深证成指", "深"),
    ("sz399006", "创业板指", "深"),
    ("sh000688", "科创50", "沪"),
)
HK_INDEX = (27, "HZ5017", "恒生科技", "港", "HKD")
STAT_ARCHIVE_LIMIT = 8 * 1024 * 1024


def request(label: str, callback: Callable[[], T]) -> T | None:
    try:
        return callback()
    except (EltdxError, OSError) as error:
        log.warning("eltdx %s unavailable: %s", label, error)
        return None


def price_points(data: MinuteSeries | None) -> list[PricePoint]:
    if data is None:
        return []
    return [
        PricePoint(time=point.time_label, price=point.price)
        for point in data.points
        if isfinite(point.price) and point.price > 0
    ]


def make_quote(
    symbol: str,
    name: str,
    market: str,
    *,
    last: float,
    previous: float,
    points: list[PricePoint],
    feed: Feed,
    **kwargs,
) -> Quote:
    has_last = isfinite(last) and last > 0
    has_previous = isfinite(previous) and previous > 0
    change = last - previous if has_last and has_previous else None
    return Quote(
        symbol=symbol,
        name=name,
        market=market,
        price=last if has_last else None,
        previous_close=previous if has_previous else None,
        change=change,
        change_pct=change / previous * 100 if change is not None else None,
        feed=feed,
        points=points,
        **kwargs,
    )


def domestic_quotes(client: TdxClient) -> list[Quote]:
    codes = [symbol for symbol, _, _ in DOMESTIC_INDEXES]
    quotes = cast(
        list[QuoteSnapshot] | None,
        request(
            "index quotes",
            lambda: client.quotes.get_snapshots(codes, on_missing="skip"),
        ),
    )
    by_code = {quote.full_code: quote for quote in quotes or []}
    return [
        make_quote(
            symbol,
            name,
            market,
            last=row.last_price,
            previous=row.pre_close_price,
            points=[],
            currency="CNY",
            feed=Feed(),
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


def apply_shanghai_ticks(
    points: list[PricePoint], chart: MacTickChart, session: date
) -> None:
    # MAC timestamps denote minute starts. Mainland K bars use minute ends.
    ticks = {
        (datetime.combine(session, tick.time) + timedelta(minutes=1)).strftime(
            "%H:%M"
        ): tick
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
                PricePoint(
                    time=bar.time.strftime("%H:%M"),
                    price=bar.close,
                    amount=bar.amount
                    if isfinite(bar.amount) and bar.amount >= 0
                    else None,
                )
                for bar in bars
                if bar.time.date() == session and isfinite(bar.close) and bar.close > 0
            ]
        if symbol == SHANGHAI_INDEX or not points:
            minutes = request(
                symbol,
                lambda symbol=symbol: cast(MinuteSeries, client.minutes.today(symbol)),
            )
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
        if symbol == SHANGHAI_INDEX and points and session is not None:
            chart = request(
                "Shanghai intraday momentum",
                lambda session=session: mac.get_tick_chart(
                    1, "000001", date=int(session.strftime("%Y%m%d"))
                ),
            )
            if chart is not None:
                apply_shanghai_ticks(points, chart, session)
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
    instrument: tuple[int, str, str, str, str | None], *, failed: bool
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
            open_now, _ = market_schedule("Hong Kong", now)
            status = "closed"
            if open_now:
                status = "delayed" if now - as_of > timedelta(minutes=2) else "live"
            feed = Feed(status=status, as_of=as_of)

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


def free_float_shares(
    client: TdxClient, session: date, previous_session: date | None
) -> dict[str, float]:
    dates = {session.strftime("%Y%m%d")}
    if previous_session is not None:
        dates.add(previous_session.strftime("%Y%m%d"))

    # Some source archives repeat identical rows. Keep one value and reject conflicting values.
    data = client.resources.download_file("zhb.zip", max_bytes=STAT_ARCHIVE_LIMIT)
    try:
        with ZipFile(BytesIO(data)) as archive:
            entry = archive.getinfo("tdxstat.cfg")
            if entry.file_size > STAT_ARCHIVE_LIMIT:
                raise ResourceFormatError(
                    "TDX free-float statistics file exceeds size limit"
                )
            rows = archive.read(entry).decode("gbk", errors="replace").splitlines()
    except (BadZipFile, KeyError) as error:
        raise ResourceFormatError(
            "TDX statistics archive missing tdxstat.cfg"
        ) from error

    values: dict[str, tuple[str, float]] = {}
    for row in rows:
        parts = row.split("|")
        if len(parts) <= 11 or parts[0] not in {"0", "1", "2"} or parts[4] not in dates:
            continue
        try:
            shares = float(parts[11]) * 10_000
        except ValueError:
            continue
        if not isfinite(shares) or shares <= 0:
            continue
        key = MARKET_PREFIXES[int(parts[0])] + parts[1].strip()
        selected_date, selected_shares = values.get(key, ("", 0))
        if selected_date < parts[4]:
            values[key] = (parts[4], shares)
        elif selected_date == parts[4] and selected_shares != shares:
            values[key] = (parts[4], 0)
    return {symbol: shares for symbol, (_, shares) in values.items() if shares > 0}


def ranking(
    mac: MacClient, client: TdxClient, shares: dict[str, float], now: datetime
) -> Rankings:
    fields = PresetField.BASIC + PresetField.VOLUME + FieldBit.SPEED_PCT
    top = request(
        "rising speed",
        lambda: mac.get_stock_quotes_list(
            Category.A,
            count=10,
            sort_type=SortType.SPEED_PCT,
            sort_order=SortOrder.DESC,
            fields=fields,
        ),
    )
    bottom = request(
        "falling speed",
        lambda: mac.get_stock_quotes_list(
            Category.A,
            count=10,
            sort_type=SortType.SPEED_PCT,
            sort_order=SortOrder.ASC,
            fields=fields,
        ),
    )
    feed = market_feed(now)
    status = (
        feed.status
        if top is not None and bottom is not None
        else "partial"
        if top or bottom
        else "unavailable"
    )
    return Rankings(
        feed=feed.model_copy(update={"status": status}),
        rising=rank_quotes(client, top or [], shares, now, feed, rising=True),
        falling=rank_quotes(client, bottom or [], shares, now, feed, rising=False),
        rising_state="failed" if top is None else "ready",
        falling_state="failed" if bottom is None else "ready",
    )


def rank_quotes(
    client: TdxClient,
    rows: Sequence[MacQuoteField],
    shares: dict[str, float],
    now: datetime,
    feed: Feed,
    *,
    rising: bool,
) -> list[Quote]:
    candidates: list[tuple[MacQuoteField, float, str]] = []
    for row in rows:
        speed = float(row.fields.get("speed_pct", 0))
        if (
            row.market not in MARKET_PREFIXES
            or not isfinite(speed)
            or (speed <= 0 if rising else speed >= 0)
        ):
            continue
        candidates.append((row, speed, MARKET_PREFIXES[row.market] + row.code))

    # The source can return rows out of order even with a sort order specified.
    direction = -1 if rising else 1
    candidates.sort(key=lambda candidate: (direction * candidate[1], candidate[2]))
    result: list[Quote] = []
    for row, speed, symbol in candidates[:5]:
        minutes = request(
            symbol,
            lambda symbol=symbol: cast(MinuteSeries, client.minutes.today(symbol)),
        )
        points = price_points(minutes)
        free_float = shares.get(symbol)
        lots = float(row.fields.get("vol", 0))
        amount = float(row.fields.get("amount", 0))
        result.append(
            make_quote(
                symbol,
                row.name or row.code,
                MAINLAND_MARKETS[row.market],
                last=float(row.fields.get("close", 0)),
                previous=float(row.fields.get("pre_close", 0)),
                points=points,
                chart_state="failed" if minutes is None else "ready",
                feed=feed,
                chart_feed=intraday_feed(
                    now,
                    minutes.trading_date if minutes else None,
                    points,
                    loaded=minutes is not None,
                ),
                speed_pct=speed,
                amount=amount if isfinite(amount) else None,
                actual_turnover_pct=lots * 10_000 / free_float
                if free_float and isfinite(lots)
                else None,
                currency="CNY",
            )
        )
    return result
