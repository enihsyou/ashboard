import gzip
import json
import logging
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta
from math import isfinite
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

from ashboard.http import USER_AGENT
from ashboard.models import Availability, Feed, LoadState, PricePoint, Quote
from ashboard.sources.quotes import make_quote

log = logging.getLogger(__name__)
SHANGHAI = ZoneInfo("Asia/Shanghai")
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
    sessions: tuple[tuple[int, int], ...]


NIKKEI = Instrument("N225", "日经 225", "JP", "JPY", ((480, 630), (690, 870)))
KOSPI = Instrument("KS11", "韩国 KOSPI", "KR", "KRW", ((480, 870),))
TAIWAN = Instrument("TWII", "台湾加权", "TW", "TWD", ((540, 810),))


def _empty_quote(instrument: Instrument, state: LoadState) -> Quote:
    return Quote(symbol=instrument.symbol, name=instrument.name, chart_state=state)


def _number(value) -> float | None:
    if value is None or value == "-":
        return None
    amount = float(value)
    return amount if isfinite(amount) else None


def _quote(
    instrument: Instrument,
    price: float,
    previous: float | None,
    as_of: datetime,
    scope: str,
    points: list[PricePoint],
    sessions: list[tuple[int, int]],
    *,
    delayed: bool = False,
) -> Quote:
    now = datetime.now(SHANGHAI)
    minute = now.hour * 60 + now.minute
    open_now = now.weekday() < 5 and any(
        start <= minute < end for start, end in sessions
    )
    status: Availability
    if not open_now:
        status = "closed"
    elif delayed or now - as_of > timedelta(minutes=2):
        status = "delayed"
    else:
        status = "live"

    return make_quote(
        instrument.symbol,
        instrument.name,
        instrument.market,
        last=price,
        previous=previous or 0,
        currency=instrument.currency,
        feed=Feed(scope=scope, status=status, as_of=as_of),
        points=points,
        chart_state="ready",
        sessions=sessions,
    )


def _get_json(url: str):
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
    *,
    delayed: bool = False,
) -> Quote | None:
    prices = {stamp: price for stamp, price in rows if price is not None and price > 0}
    if not prices:
        return None
    last = max(prices)
    points = [
        PricePoint(time=stamp.strftime("%H:%M"), price=price)
        for stamp, price in sorted(prices.items())
        if stamp.date() == last.date()
    ]
    return _quote(
        instrument,
        prices[last],
        previous,
        last,
        scope,
        points,
        list(instrument.sessions),
        delayed=delayed,
    )


def _read_naver(instrument: Instrument, path: str, zone: ZoneInfo) -> Quote:
    try:
        data = _get_json(f"{NAVER_CHART}/{path}?periodType=day")
        rows = []
        for row in data["priceInfos"]:
            raw = row["localDateTime"]
            stamp = (
                datetime.strptime(raw, "%Y%m%d%H%M%S")
                .replace(tzinfo=zone)
                .astimezone(SHANGHAI)
            )
            minute = stamp.hour * 60 + stamp.minute
            # NAVER can include a Nikkei point inside the lunch break.
            if instrument is NIKKEI and not any(
                start <= minute <= end for start, end in instrument.sessions
            ):
                continue
            rows.append((stamp, _number(row.get("currentPrice"))))
        return _minute_quote(
            instrument,
            "NAVER 证券",
            _number(data.get("lastClosePrice")),
            rows,
            delayed=instrument is NIKKEI,
        ) or _empty_quote(instrument, "ready")
    except (
        OSError,
        EOFError,
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
    ) as error:
        log.warning("NAVER %s minute data unavailable: %s", instrument.symbol, error)
        return _empty_quote(instrument, "failed")


def _read_taiwan() -> Quote:
    try:
        data = _get_json(TAIWAN_CHART)
        if data["rtcode"] != "0000" or data["ch"] != "t00.tw":
            return _empty_quote(TAIWAN, "failed")
        return _minute_quote(
            TAIWAN,
            "台湾证交所 MIS",
            _number(data["infoArray"][0].get("y")),
            (
                (
                    datetime.fromtimestamp(int(row["t"]) / 1000, SHANGHAI),
                    _number(row.get("c")),
                )
                for row in data["ohlcArray"]
            ),
        ) or _empty_quote(TAIWAN, "ready")
    except (
        OSError,
        EOFError,
        ValueError,
        KeyError,
        IndexError,
        TypeError,
        AttributeError,
    ) as error:
        log.warning("TWSE TAIEX minute data unavailable: %s", error)
        return _empty_quote(TAIWAN, "failed")


def read_apac_quote(symbol: str) -> Quote:
    if symbol == "N225":
        return _read_naver(NIKKEI, "foreign/index/.N225", TOKYO)
    if symbol == "KS11":
        return _read_naver(KOSPI, "domestic/index/KOSPI", SEOUL)
    return _read_taiwan()
