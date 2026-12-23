import logging
from collections.abc import Iterable
from datetime import datetime
from http.client import HTTPException
from math import isfinite
from threading import Lock
from typing import Any
from zoneinfo import ZoneInfo

from ashboard.calendar import CALENDARS, SHANGHAI, quote_status
from ashboard.http import get_json
from ashboard.instruments import (
    HK_INDEX,
    INDEXES,
    KOSPI,
    NIKKEI,
    TAIWAN,
    Instrument,
    make_quote,
)
from ashboard.models import Feed, PricePoint, Quote
from ashboard.sources import eastmoney

log = logging.getLogger(__name__)
_apac_lock = Lock()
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
    return amount if isfinite(amount) else None


def _minute_quote(
    instrument: Instrument,
    scope: str,
    previous: float | None,
    rows: Iterable[tuple[datetime, float | None]],
    *,
    delayed: bool,
    amounts: dict[datetime, float] | None = None,
) -> Quote:
    market = CALENDARS[instrument.session_key]
    prices = {
        stamp: price
        for stamp, price in rows
        if price is not None and price > 0 and market.contains_minute(stamp)
    }
    if not prices:
        return make_quote(Quote, instrument, chart_state="ready")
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
        Quote,
        instrument,
        last=prices[as_of],
        previous=previous,
        feed=Feed(scope=scope, status=status, as_of=as_of),
        points=points,
        chart_state="ready",
        sessions=market.sessions_minutes() if instrument != HK_INDEX else [],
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
        yield stamp, _number(row.get("currentPrice"))


def _primary(instrument: Instrument) -> Quote | None:
    secid = "124.HSTECH" if instrument == HK_INDEX else f"100.{instrument.symbol}"
    trends = eastmoney.read_trends(secid)
    if trends is None:
        return None
    quote = _minute_quote(
        instrument,
        "东方财富",
        trends.previous,
        trends.rows,
        delayed=False,
        amounts=trends.amounts,
    )
    return quote if quote.points else None


def read_hang_seng_tech() -> Quote | None:
    with _apac_lock:
        return _primary(HK_INDEX)


def read_apac_quote(symbol: str) -> Quote:
    instrument = INDEXES[symbol]
    with _apac_lock:
        return _primary(instrument) or _fallback_quote(instrument)


def _fallback_quote(instrument: Instrument) -> Quote:
    try:
        data = get_json(FALLBACK_URLS[instrument.symbol])
        if instrument is TAIWAN:
            if data["rtcode"] != "0000" or data["ch"] != "t00.tw":
                return make_quote(Quote, instrument, chart_state="failed")
            return _minute_quote(
                instrument,
                "台湾证交所 MIS",
                _number(data["infoArray"][0].get("y")),
                (
                    (
                        datetime.fromtimestamp(int(row["t"]) / 1000, SHANGHAI),
                        _number(row.get("c")),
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
    except (
        HTTPException,
        OSError,
        EOFError,
        ValueError,
        KeyError,
        IndexError,
        TypeError,
        AttributeError,
    ) as error:
        source = "TWSE TAIEX" if instrument is TAIWAN else f"NAVER {instrument.symbol}"
        log.warning("%s minute data unavailable: %s", source, error)
        return make_quote(Quote, instrument, chart_state="failed")
