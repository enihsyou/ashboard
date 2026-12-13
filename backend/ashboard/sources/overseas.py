import gzip
import json
import logging
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from functools import cached_property
from math import isfinite
from typing import Any
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

from ashboard.http import USER_AGENT
from ashboard.models import Feed, LoadState, PricePoint, Quote
from ashboard.schedule import SESSIONS, SHANGHAI, quote_status
from ashboard.sources.quotes import make_quote

log = logging.getLogger(__name__)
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
            (start.hour * 60 + start.minute, end.hour * 60 + end.minute)
            for start, end in SESSIONS[self.symbol]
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


def _get_json(url: str) -> dict[str, Any]:
    request = Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
            "Accept-Encoding": "gzip",
        },
    )
    with urlopen(request, timeout=10) as response:
        if response.headers.get("Content-Encoding") == "gzip":
            with gzip.GzipFile(fileobj=response) as body:
                return json.load(body)
        return json.load(response)


def _minute_quote(
    instrument: Instrument,
    scope: str,
    previous: float | None,
    rows: Iterable[tuple[datetime, float | None]],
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
    status = quote_status(
        now, as_of, SESSIONS[instrument.symbol], delayed=instrument is NIKKEI
    )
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


def read_apac_quote(symbol: str) -> Quote:
    instrument = INSTRUMENTS.get(symbol, TAIWAN)
    try:
        data = _get_json(instrument.url)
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
            )
        return _minute_quote(
            instrument,
            "NAVER 证券",
            _number(data.get("lastClosePrice")),
            _naver_rows(instrument, data),
        )
    except (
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
