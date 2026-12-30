"""Exchange holiday and half-day schedules backed by `holidays`."""

from datetime import date
from functools import lru_cache

import holidays as holiday_lib
from holidays.constants import HALF_DAY, PUBLIC

from ashboard.instruments import SessionKey

SATURDAY = 5
EXCHANGE_CALENDARS: dict[SessionKey, tuple[str, str, bool]] = {
    "CN": ("XSHG", "zh_CN", False),
    "HK": ("XHKG", "zh_CN", True),
    "JP": ("XJPX", "zh_CN", False),
    "KR": ("XKRX", "en_US", False),
    "TW": ("XTAI", "zh_CN", False),
}


@lru_cache(maxsize=32)
def _year_holidays(key: SessionKey, year: int) -> dict[date, tuple[str, bool]]:
    market, language, has_half_day = EXCHANGE_CALENDARS[key]
    days: dict[date, tuple[str, bool]] = {}
    categories = (
        ((PUBLIC, False), (HALF_DAY, True)) if has_half_day else ((PUBLIC, False),)
    )
    for category, half_day in categories:
        cal = holiday_lib.financial_holidays(
            market, years=year, categories=category, language=language
        )
        for day, raw_name in cal.items():
            if day.weekday() >= SATURDAY:
                continue
            name = raw_name.split(";")[0].removesuffix("（半日交易日）").strip()
            if name and (day not in days or not half_day):
                days[day] = (name, half_day)
    return days


def scheduled_holiday(key: SessionKey, day: date) -> tuple[str, bool] | None:
    """查询交易所节假日名称及是否只交易半天，周末由调用方判断。"""
    return _year_holidays(key, day.year).get(day)
