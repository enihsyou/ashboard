"""Annual exchange holiday calendars: Eastmoney for CN/HK and `holidays` for JP/KR/TW."""

import asyncio
import json
import logging
from datetime import date, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import holidays as holiday_lib

from ashboard import calendar
from ashboard.cache_utils import atomic_write
from ashboard.calendar import DAY, SATURDAY, SHANGHAI
from ashboard.constants import HOLIDAY_PAGE_SIZE
from ashboard.http import PARSE_ERRORS, TRANSPORT_ERRORS, get_json
from ashboard.instruments import SessionKey

log = logging.getLogger(__name__)
HolidayMap = dict[tuple[SessionKey, date], tuple[str, bool]]
MARKETS: dict[str, SessionKey] = {"A股": "CN", "港股": "HK"}
APAC_EXCHANGES: tuple[tuple[SessionKey, str, str], ...] = (
    ("JP", "XJPX", "zh_CN"),
    ("KR", "XKRX", "en_US"),
    ("TW", "XTAI", "zh_CN"),
)
URL = "https://datacenter-web.eastmoney.com/api/data/v1/get"


def parse_calendar(payload: dict[str, Any], year: int) -> HolidayMap:
    result = payload["result"]
    rows = result["data"]
    if result["count"] != len(rows):
        raise ValueError("incomplete holiday response")
    days: HolidayMap = {}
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


def apac_holidays(year: int) -> HolidayMap:
    days: HolidayMap = {}
    years = (year, year + 1)
    for key, market, language in APAC_EXCHANGES:
        cal = holiday_lib.financial_holidays(market, years=years, language=language)
        for day, raw_name in cal.items():
            if day.weekday() >= SATURDAY:
                continue
            name = raw_name.split(";")[0].strip()
            if name:
                days[key, day] = (name, False)
    return days


def refresh(path: Path, today: date) -> None:
    apac = apac_holidays(today.year)
    eastmoney: HolidayMap = {
        item: value
        for item, value in calendar.holidays.items()
        if item[0] in MARKETS.values()
    }
    if path.exists():
        try:
            saved = json.loads(path.read_bytes())
            fetched = date.fromisoformat(saved["fetched"])
            eastmoney = parse_calendar(saved["payload"], fetched.year)
            calendar.holidays = {**apac, **eastmoney}
            if fetched == today:
                return
        except (OSError, *PARSE_ERRORS) as error:
            log.warning("Invalid holiday cache: %s", error)
    calendar.holidays = {**apac, **eastmoney}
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
        eastmoney = parse_calendar(payload, today.year)
        calendar.holidays = {**apac, **eastmoney}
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
