import logging
from collections.abc import Callable, Iterable
from datetime import datetime
from math import isfinite
from typing import Any
from zoneinfo import ZoneInfo

from ashboard.calendar import CALENDARS, SHANGHAI, hours, observe_periods, quote_status
from ashboard.http import PARSE_ERRORS, TRANSPORT_ERRORS, SourceChain, get_json
from ashboard.instruments import (
    HK_INDEX,
    INDEXES,
    KOSPI,
    NIKKEI,
    TAIWAN,
    Instrument,
    make_quote,
)
from ashboard.metrics import upstream
from ashboard.models import Feed, IndexRead, PricePoint
from ashboard.sources import eastmoney

log = logging.getLogger(__name__)
_sources = SourceChain("东方财富分时")
TOKYO = ZoneInfo("Asia/Tokyo")
SEOUL = ZoneInfo("Asia/Seoul")
NAVER_CHART = "https://api.stock.naver.com/chart"
TAIWAN_CHART = (
    "https://mis.twse.com.tw/stock/api/getChartOhlcStatis.jsp?ex=tse&ch=t00.tw"
)


FALLBACK_URLS = {
    NIKKEI.symbol: f"{NAVER_CHART}/foreign/index/.N225?periodType=day",
    KOSPI.symbol: f"{NAVER_CHART}/domestic/index/KOSPI?periodType=day",
    TAIWAN.symbol: TAIWAN_CHART,
}


def _number(value: str | int | float | None) -> float | None:
    if value is None or value == "-":
        return None
    amount = float(value)
    if not isfinite(amount):
        raise ValueError(f"non-finite quote value {value}")
    return amount


def _minute_quote(
    instrument: Instrument,
    scope: str,
    previous: float | None,
    rows: Iterable[tuple[datetime, float | None]],
    *,
    delayed: bool,
    amounts: dict[datetime, float] | None = None,
) -> IndexRead:
    key = instrument.session_key
    day = datetime.now(SHANGHAI).date()
    market = hours(key, day) or CALENDARS[key]
    prices = {}
    for stamp, price in rows:
        clock = market if stamp.date() == day else CALENDARS[key]
        if price is None or not clock.contains_minute(stamp):
            continue
        if price <= 0 or not isfinite(price):
            log.warning(
                "%s %s %s invalid price=%s", scope, instrument.symbol, stamp, price
            )
            continue
        prices[stamp] = price
    if not prices:
        return make_quote(IndexRead, instrument, chart_state="ready")
    as_of = max(prices)
    points = [
        PricePoint(
            time=stamp.strftime("%H:%M"),
            price=price,
            amount=amounts.get(stamp) if amounts else None,
        )
        for stamp, price in sorted(prices.items())
        if stamp.date() == as_of.date()
    ]
    status = quote_status(datetime.now(SHANGHAI), as_of, market, delayed=delayed)
    return make_quote(
        IndexRead,
        instrument,
        last=prices[as_of],
        previous=previous,
        feed=Feed(scope=scope, state=status, as_of=as_of),
        points=points,
        chart_state="ready",
    )


def _naver_rows(
    instrument: Instrument, data: dict[str, Any]
) -> Iterable[tuple[datetime, float | None]]:
    zone = TOKYO if instrument == NIKKEI else SEOUL
    for row in data["priceInfos"]:
        stamp = (
            datetime.strptime(row["localDateTime"], "%Y%m%d%H%M%S")
            .replace(tzinfo=zone)
            .astimezone(SHANGHAI)
        )
        yield stamp, _number(row["currentPrice"])


def secid_for(instrument: Instrument) -> str:
    return "124.HSTECH" if instrument == HK_INDEX else f"100.{instrument.symbol}"


def _primary(instrument: Instrument) -> IndexRead | None:
    secid = secid_for(instrument)
    trends = eastmoney.read_trends(secid)
    if trends is None:
        return None
    if trends.periods and trends.rows:
        latest = max(stamp for stamp, _ in trends.rows)
        if latest.date() == datetime.now(SHANGHAI).date():
            try:
                observe_periods(instrument.session_key, latest, trends.periods)
            except PARSE_ERRORS as error:
                log.warning("Ignoring %s trading periods: %s", secid, error)
    quote = _minute_quote(
        instrument,
        "东方财富",
        trends.previous,
        trends.rows,
        delayed=False,
        amounts=trends.amounts,
    )
    if not quote.points:
        log.warning("东方财富分时 %s has no in-session prices", secid)
        return None
    return quote


def read_hang_seng_tech(fallback: Callable[[], IndexRead]) -> IndexRead:
    return _sources.read(HK_INDEX.symbol, lambda: _primary(HK_INDEX), "eltdx", fallback)


def read_apac_quote(symbol: str) -> IndexRead:
    instrument = INDEXES[symbol]
    source = "TWSE" if instrument == TAIWAN else "NAVER"
    return _sources.read(
        symbol,
        lambda: _primary(instrument),
        source,
        lambda: _fallback_quote(instrument, source),
    )


def _fallback_quote(instrument: Instrument, source: str) -> IndexRead:
    try:
        with upstream("twse" if instrument is TAIWAN else "naver"):
            data = get_json(FALLBACK_URLS[instrument.symbol])
        if instrument is TAIWAN:
            if data["rtcode"] != "0000" or data["ch"] != "t00.tw":
                raise ValueError(
                    f"unexpected TWSE response rtcode={data.get('rtcode')} ch={data.get('ch')}"
                )
            return _minute_quote(
                instrument,
                "台湾证交所 MIS",
                _number(data["infoArray"][0].get("y")),
                (
                    (
                        datetime.fromtimestamp(int(row["t"]) / 1000, SHANGHAI),
                        _number(row["c"]),
                    )
                    for row in data["ohlcArray"]
                ),
                delayed=True,
            )
        return _minute_quote(
            instrument,
            "NAVER 证券",
            _number(data.get("lastClosePrice")),
            _naver_rows(instrument, data),
            delayed=True,
        )
    except (*TRANSPORT_ERRORS, *PARSE_ERRORS) as error:
        log.warning(
            "%s %s minute data unavailable: %r", source, instrument.symbol, error
        )
        return make_quote(IndexRead, instrument, chart_state="failed")
