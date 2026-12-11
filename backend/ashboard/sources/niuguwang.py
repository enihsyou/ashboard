import json
import logging
from datetime import date, datetime
from math import isfinite
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

from ashboard.http import USER_AGENT
from ashboard.models import FlowPoint, FlowValues, Funding
from ashboard.sources.totals import market_feed

log = logging.getLogger(__name__)
SHANGHAI = ZoneInfo("Asia/Shanghai")
FUNDING_URL = (
    "https://stq.niuguwang.com/taoquant/CapitalFlows/Index"
    "?s=_test&version=6.9.5&packtype=1&night=0"
)


def read_funding(trade_date: date, now: datetime) -> Funding | None:
    amounts: dict[datetime, float] = {}
    try:
        # The upstream rejects Python's default HTTP user agent.
        request = Request(FUNDING_URL, headers={"User-Agent": USER_AGENT})
        with urlopen(request, timeout=3) as response:
            payload = json.load(response)
        for row in payload["data"]["todaylines"]["lines"]:
            stamp = datetime.strptime(row["time"], "%Y%m%d%H%M%S").replace(
                tzinfo=SHANGHAI
            )
            if stamp.date() != trade_date:
                continue
            amount = float(row["netinflow"])
            if not isfinite(amount):
                raise ValueError("non-finite funding amount")
            amounts[stamp] = amount
    except (OSError, ValueError, KeyError, TypeError) as error:
        log.warning("Niuguwang market funding unavailable: %s", error)
        return None
    if not amounts:
        return Funding(feed=market_feed(now), source="牛股王")

    stamps = sorted(amounts)
    latest = stamps[-1]
    return Funding(
        feed=market_feed(now, latest),
        source="牛股王",
        current=FlowValues(main_net=amounts[latest]),
        points=[
            FlowPoint(time=stamp.strftime("%H:%M"), main_net=amounts[stamp])
            for stamp in stamps
        ],
    )
