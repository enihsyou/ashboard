"""Eastmoney's mainland and Hong Kong exchange calendar, excluding Connect."""

import asyncio
import json
import logging
from datetime import date, datetime
from pathlib import Path
from urllib.parse import urlencode

from ashboard import calendar
from ashboard.cache_utils import atomic_write
from ashboard.calendar import DAY, SHANGHAI
from ashboard.constants import HOLIDAY_PAGE_SIZE
from ashboard.http import PARSE_ERRORS, TRANSPORT_ERRORS, get_json
from ashboard.instruments import SessionKey

log = logging.getLogger(__name__)
MARKETS: dict[str, SessionKey] = {"A股": "CN", "港股": "HK"}
URL = "https://datacenter-web.eastmoney.com/api/data/v1/get"


def parse_calendar(
    payload: dict, year: int
) -> dict[tuple[SessionKey, date], tuple[str, bool]]:
    result = payload["result"]
    rows = result["data"]
    if result["count"] != len(rows):
        raise ValueError("incomplete holiday response")
    days = {}
    for row in rows:
        key = MARKETS.get(row["MKT"])
        if key is None:
            continue
        start = datetime.fromisoformat(row["SDATE"]).date()
        end = datetime.fromisoformat(row["EDATE"]).date()
        if start > end or end.year > year + 1 or start.year < year - 1:
            raise ValueError("invalid holiday range")
        # The description may include an incorrect close time in parentheses.
        name = row["HOLIDAY"].split("(")[0].strip()
        while start <= end:
            days[key, start] = (name, row["XS"] == "1")
            start += DAY
    if {key for key, day in days if day.year == year} != set(MARKETS.values()):
        raise ValueError("missing exchange calendar")
    return days


def refresh(path: Path, today: date) -> None:
    if path.exists():
        try:
            saved = json.loads(path.read_bytes())
            fetched = date.fromisoformat(saved["fetched"])
            calendar.holidays = parse_calendar(saved["payload"], fetched.year)
            if fetched == today:
                return
        except (OSError, *PARSE_ERRORS) as error:
            log.warning("Invalid holiday cache: %s", error)
    query = urlencode(
        dict(
            reportName="RPTA_WEB_ZGXSRL",
            columns="ALL",
            pageSize=HOLIDAY_PAGE_SIZE,
            filter=f"(EDATE>='{today.year}-01-01')(SDATE<'{today.year + 2}-01-01')",
        )
    )
    try:
        payload = get_json(f"{URL}?{query}")
        calendar.holidays = parse_calendar(payload, today.year)
        atomic_write(
            path, json.dumps(dict(fetched=today.isoformat(), payload=payload)).encode()
        )
    except (*TRANSPORT_ERRORS, *PARSE_ERRORS) as error:
        log.warning("Holiday refresh failed, retaining existing calendar: %s", error)


async def refresh_daily(path: Path) -> None:
    while True:
        now = datetime.now(SHANGHAI)
        tomorrow = now.replace(hour=0, minute=0, second=0, microsecond=0) + DAY
        await asyncio.sleep((tomorrow - now).total_seconds())
        await asyncio.to_thread(refresh, path, tomorrow.date())
