from __future__ import annotations

import logging
from collections.abc import Callable, Sequence
from datetime import date, datetime
from io import BytesIO
from math import isfinite
from typing import TypeVar
from zipfile import BadZipFile, ZipFile
from zoneinfo import ZoneInfo

from eltdx import ExTdxClient, MacClient, TdxClient
from eltdx.exceptions import EltdxError, ResourceFormatError
from eltdx.mac.bitmap import FieldBit, PresetField
from eltdx.mac.enums import Category, SortOrder, SortType
from eltdx.mac.models import MacQuoteField
from eltdx.models.minute import MinuteSeries

from ashboard.models import Feed, PricePoint, Quote, Rankings
from ashboard.sources.totals import MAINLAND_MARKETS, MARKET_PREFIXES, MARKET_SCOPE

log = logging.getLogger(__name__)
T = TypeVar("T")
DOMESTIC_INDEXES = (
    ("sh000001", "上证指数", "沪"),
    ("sz399006", "创业板指", "深"),
    ("sh000688", "科创50", "沪"),
)
HK_INDEX = (27, "HZ5017", "恒生科技", "港", "HKD")
ASIA = (
    (12, "N225", "日经225", "东京", "JPY"),
    (12, "TWII", "台湾加权", "台北", "TWD"),
    (12, "KS11", "韩国 KOSPI", "首尔", "KRW"),
)
GLOBAL = (
    (16, "GC00W", "COMEX 黄金主连", "COMEX", "USD"),
    (17, "CL00W", "WTI 原油主连", "NYMEX", "USD"),
)
NQ_FUTURE = (18, "NQ00Y", "小型纳指当月连续", "CME", "USD")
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


def domestic_indexes(client: TdxClient, feed: Feed) -> list[Quote]:
    codes = [symbol for symbol, _, _ in DOMESTIC_INDEXES]
    quotes = request(
        "index quotes", lambda: client.quotes.get_snapshots(codes, on_missing="skip")
    )
    by_code = {quote.full_code: quote for quote in quotes or []}
    indexes: list[Quote] = []
    for symbol, name, market in DOMESTIC_INDEXES:
        row = by_code.get(symbol)
        series = request(
            symbol,
            lambda symbol=symbol: client.bars.get(
                symbol, period="1min", kind="index", count=240
            ),
        )
        if series is not None and series.bars:
            session = series.bars[-1].time.date()
            # For these indices TDX's minute volume is a scaled turnover field.
            points = [
                PricePoint(
                    time=bar.time.strftime("%H:%M"),
                    price=bar.close,
                    amount=bar.amount
                    if isfinite(bar.amount) and bar.amount >= 0
                    else None,
                )
                for bar in series.bars
                if bar.time.date() == session and isfinite(bar.close) and bar.close > 0
            ]
        else:
            points = price_points(
                request(symbol, lambda symbol=symbol: client.minutes.today(symbol))
            )
        indexes.append(
            make_quote(
                symbol,
                name,
                market,
                last=row.last_price if row else 0,
                previous=row.pre_close_price if row else 0,
                points=points,
                currency="CNY",
                feed=feed
                if row and points
                else Feed(
                    status="partial" if row or points else "unavailable",
                    as_of=feed.as_of,
                ),
            )
        )
    return indexes


def unavailable_quote(instrument: tuple[int, str, str, str, str | None]) -> Quote:
    _, symbol, name, market, currency = instrument
    return Quote(symbol=symbol, name=name, market=market, currency=currency)


def external_quote(
    client: ExTdxClient, instrument: tuple[int, str, str, str, str | None]
) -> Quote:
    venue, symbol, name, market, currency = instrument
    quote = request(symbol, lambda: client.get_instrument_quote(venue, symbol))
    if quote is None or not isfinite(quote.price) or quote.price <= 0:
        return unavailable_quote(instrument)
    points: list[PricePoint] = []
    feed = Feed(status="partial")
    if instrument == HK_INDEX:
        bars = request(
            symbol, lambda: client.get_instrument_bars(7, venue, symbol, count=330)
        )
        if bars:
            local_zone = ZoneInfo("Asia/Hong_Kong")
            bar = bars[-1]
            as_of = datetime(
                bar.year, bar.month, bar.day, bar.hour, bar.minute, tzinfo=local_zone
            )
            current = datetime.now(local_zone)
            hhmm = current.hour * 100 + current.minute
            closed = current.weekday() >= 5 or not (
                930 <= hhmm < 1200 or 1300 <= hhmm < 1600
            )
            feed = Feed(status="closed" if closed else "partial", as_of=as_of)
            # HZ5017 EX bar amounts are in HKD millions, verified against MAC EX quotes.
            points = [
                PricePoint(
                    time=f"{bar.hour:02}:{bar.minute:02}",
                    price=bar.close,
                    amount=bar.amount * 1_000_000
                    if isfinite(bar.amount) and bar.amount >= 0
                    else None,
                )
                for bar in bars
                if (bar.year, bar.month, bar.day)
                == (as_of.year, as_of.month, as_of.day)
                and isfinite(bar.close)
                and bar.close > 0
            ]
    if not points:
        rows = request(symbol, lambda: client.get_minute_time_data(venue, symbol))
        points = [
            PricePoint(time=f"{row.hour % 24:02}:{row.minute:02}", price=row.price)
            for row in rows or []
            if isfinite(row.price) and row.price > 0
        ]

    return make_quote(
        symbol,
        name,
        market,
        last=quote.price,
        previous=quote.pre_close,
        points=points,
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
    mac: MacClient, client: TdxClient, shares: dict[str, float], feed: Feed
) -> Rankings:
    fields = PresetField.BASIC + PresetField.VOLUME + FieldBit.SPEED_PCT
    top = request(
        "rising speed",
        lambda: mac.get_stock_quotes_list(
            Category.A,
            count=5,
            sort_type=SortType.SPEED_PCT,
            sort_order=SortOrder.DESC,
            fields=fields,
        ),
    )
    bottom = request(
        "falling speed",
        lambda: mac.get_stock_quotes_list(
            Category.A,
            count=5,
            sort_type=SortType.SPEED_PCT,
            sort_order=SortOrder.ASC,
            fields=fields,
        ),
    )
    status = (
        feed.status
        if top is not None and bottom is not None
        else "partial"
        if top or bottom
        else "unavailable"
    )
    return Rankings(
        feed=Feed(status=status, scope=MARKET_SCOPE, as_of=feed.as_of),
        rising=rank_quotes(client, top or [], shares, feed, rising=True),
        falling=rank_quotes(client, bottom or [], shares, feed, rising=False),
    )


def rank_quotes(
    client: TdxClient,
    rows: Sequence[MacQuoteField],
    shares: dict[str, float],
    feed: Feed,
    *,
    rising: bool,
) -> list[Quote]:
    result: list[Quote] = []
    for row in rows:
        speed = float(row.fields.get("speed_pct", 0))
        if (
            row.market not in MARKET_PREFIXES
            or not isfinite(speed)
            or (speed <= 0 if rising else speed >= 0)
        ):
            continue
        symbol = MARKET_PREFIXES[row.market] + row.code
        points = price_points(
            request(symbol, lambda symbol=symbol: client.minutes.today(symbol))
        )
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
                feed=feed if points else Feed(status="partial", as_of=feed.as_of),
                speed_pct=speed,
                amount=amount if isfinite(amount) else None,
                actual_turnover_pct=lots * 10_000 / free_float
                if free_float and isfinite(lots)
                else None,
                currency="CNY",
            )
        )
    return result
