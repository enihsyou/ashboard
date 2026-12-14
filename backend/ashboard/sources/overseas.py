import logging
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from functools import cached_property
from http.client import HTTPException
from math import isfinite
from threading import Lock
from typing import Any
from zoneinfo import ZoneInfo

from ashboard.http import get_json
from ashboard.models import Feed, LoadState, PricePoint, Quote
from ashboard.schedule import HONG_KONG, SESSIONS, SHANGHAI, quote_status
from ashboard.sources import eastmoney
from ashboard.sources.quotes import HK_INDEX, make_quote

log = logging.getLogger(__name__)
_apac_lock = Lock()
TOKYO = ZoneInfo("Asia/Tokyo")
SEOUL = ZoneInfo("Asia/Seoul")
NAVER_CHART = "https://api.stock.naver.com/chart"
TAIWAN_CHART = (
    "https://mis.twse.com.tw/stock/api/getChartOhlcStatis.jsp?ex=tse&ch=t00.tw"
)


@dataclass(frozen=True)
class Instrument:
    symbol: str
    name: str
    market: str
    currency: str
    url: str
    zone: ZoneInfo

    @cached_property
    def sessions(self) -> tuple[tuple[int, int], ...]:
        return tuple(
            (
                session.start.hour * 60 + session.start.minute,
                session.end.hour * 60 + session.end.minute,
            )
            for session in SESSIONS[self.symbol]
        )


NIKKEI = Instrument(
    "N225",
    "日经 225",
    "JP",
    "JPY",
    f"{NAVER_CHART}/foreign/index/.N225?periodType=day",
    TOKYO,
)
KOSPI = Instrument(
    "KS11",
    "韩国 KOSPI",
    "KR",
    "KRW",
    f"{NAVER_CHART}/domestic/index/KOSPI?periodType=day",
    SEOUL,
)
TAIWAN = Instrument("TWII", "台湾加权", "TW", "TWD", TAIWAN_CHART, SHANGHAI)
INSTRUMENTS = {item.symbol: item for item in (NIKKEI, KOSPI, TAIWAN)}
APAC_SYMBOLS = tuple(INSTRUMENTS)


def _empty_quote(instrument: Instrument, state: LoadState) -> Quote:
    return Quote(
        symbol=instrument.symbol,
        name=instrument.name,
        market=instrument.market,
        currency=instrument.currency,
        chart_state=state,
    )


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
) -> Quote:
    prices = {stamp: price for stamp, price in rows if price is not None and price > 0}
    if not prices:
        return _empty_quote(instrument, "ready")
    as_of = max(prices)
    points = [
        PricePoint(time=stamp.strftime("%H:%M"), price=price)
        for stamp, price in sorted(prices.items())
        if stamp.date() == as_of.date()
    ]
    now = datetime.now(SHANGHAI)
    status = quote_status(now, as_of, SESSIONS[instrument.symbol], delayed=delayed)
    return make_quote(
        Quote,
        instrument.symbol,
        instrument.name,
        instrument.market,
        last=prices[as_of],
        previous=previous or 0,
        currency=instrument.currency,
        feed=Feed(scope=scope, status=status, as_of=as_of),
        points=points,
        chart_state="ready",
        sessions=list(instrument.sessions),
    )


def _naver_rows(
    instrument: Instrument, data: dict[str, Any]
) -> Iterable[tuple[datetime, float | None]]:
    sessions = instrument.sessions
    for row in data["priceInfos"]:
        stamp = (
            datetime.strptime(row["localDateTime"], "%Y%m%d%H%M%S")
            .replace(tzinfo=instrument.zone)
            .astimezone(SHANGHAI)
        )
        # NAVER can include a Nikkei point inside the lunch break.
        if instrument is NIKKEI:
            minute = stamp.hour * 60 + stamp.minute
            if not any(start <= minute <= end for start, end in sessions):
                continue
        yield stamp, _number(row.get("currentPrice"))


def read_hang_seng_tech() -> Quote | None:
    with _apac_lock:
        trends = eastmoney.read_trends("124.HSTECH")
    if trends is None:
        return None
    _, symbol, name, market, currency = HK_INDEX
    prices = dict(trends.rows)
    last = max(prices)
    quote = make_quote(
        Quote,
        symbol,
        name,
        market,
        currency=currency,
        last=prices[last],
        previous=trends.previous,
        feed=Feed(
            scope="东方财富",
            status=quote_status(datetime.now(SHANGHAI), last, HONG_KONG),
            as_of=last,
        ),
        points=[
            PricePoint(
                time=stamp.strftime("%H:%M"),
                price=price,
                amount=trends.amounts.get(stamp),
            )
            for stamp, price in sorted(prices.items())
            if stamp.date() == last.date()
        ],
        chart_state="ready",
    )
    quote.change, quote.change_pct = trends.change, trends.change_pct
    return quote


def read_apac_quote(symbol: str) -> Quote:
    instrument = INSTRUMENTS.get(symbol, TAIWAN)
    # Keep the cooldown check and both HTTP sources in the same critical section.
    with _apac_lock:
        trends = eastmoney.read_trends(f"100.{instrument.symbol}")
        if trends:
            quote = _minute_quote(
                instrument, "东方财富", trends.previous, trends.rows, delayed=False
            )
            quote.change, quote.change_pct = trends.change, trends.change_pct
            return quote
        return _fallback_quote(instrument)


def _fallback_quote(instrument: Instrument) -> Quote:
    try:
        data = get_json(instrument.url)
        if instrument is TAIWAN:
            if data["rtcode"] != "0000" or data["ch"] != "t00.tw":
                return _empty_quote(instrument, "failed")
            return _minute_quote(
                instrument,
                "台湾证交所 MIS",
                _number(data["infoArray"][0].get("y")),
                (
                    (
                        datetime.fromtimestamp(int(row["t"]) / 1000, instrument.zone),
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
        return _empty_quote(instrument, "failed")
