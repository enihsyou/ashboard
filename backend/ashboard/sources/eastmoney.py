import logging
from dataclasses import dataclass
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from http.client import HTTPException
from math import isfinite
from time import monotonic
from typing import Any

from ashboard.http import get_json
from ashboard.schedule import SHANGHAI

log = logging.getLogger(__name__)
REFERER = "https://quote.eastmoney.com/"
# The standard /api/qt route has been refusing trends2 while the anonymous
# web guest route keeps working, so use the guest routes on both hosts.
TRENDS_ROUTES = (
    "https://push2.eastmoney.com/webguest/api/qt/stock/trends2/get",
    "https://pushguest.eastmoney.com/webguest/api/qt/stock/trends2/get",
)
TRENDS_QUERY = (
    "fields1=f1,f2,f3,f4,f5,f6,f7,f8"
    "&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ndays=1&iscr=0"
)
_cooldown_until = 0.0


@dataclass(frozen=True)
class Trends:
    previous: float
    rows: list[tuple[datetime, float]]
    change: float
    change_pct: float


def _parse(payload: dict[str, Any]) -> Trends | None:
    try:
        if payload.get("rc") != 0 or not (data := payload.get("data")):
            return None
        previous = float(data["preClose"])
        decimals = int(data["decimal"])
        if not isfinite(previous) or previous <= 0:
            return None
        rows = []
        for line in data["trends"]:
            stamp, _, close, *_ = line.split(",")
            price = float(close)
            if isfinite(price) and price > 0:
                # Eastmoney already reports overseas markets in Beijing time.
                minute = datetime.strptime(stamp, "%Y-%m-%d %H:%M").replace(
                    tzinfo=SHANGHAI
                )
                rows.append((minute, price))
        if not rows:
            return None
        last = max(rows, key=lambda row: row[0])[1]
        base = Decimal(str(previous))
        change = Decimal(str(last)) - base
        unit = Decimal(1).scaleb(-decimals)
        return Trends(
            previous,
            rows,
            float(change.quantize(unit, rounding=ROUND_HALF_UP)),
            float((change * 100 / base).quantize(unit, rounding=ROUND_HALF_UP)),
        )
    except (
        InvalidOperation,
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
        OverflowError,
    ):
        return None


def read_trends(symbol: str) -> Trends | None:
    global _cooldown_until
    if _cooldown_until:
        if monotonic() < _cooldown_until:
            return None
        _cooldown_until = 0
        log.warning("东方财富分时冷却结束，恢复请求")

    suffix = f"?{TRENDS_QUERY}&secid=100.{symbol}"
    errors: list[BaseException] = []
    for route in TRENDS_ROUTES:
        try:
            payload = get_json(f"{route}{suffix}", referer=REFERER)
        except (OSError, EOFError, HTTPException) as error:
            errors.append(error)
            continue
        except ValueError:
            continue
        trends = _parse(payload)
        if trends is not None:
            return trends
    if errors:
        _cooldown_until = monotonic() + 300
        log.warning("东方财富分时全部路径不可用，暂停请求 5 分钟：%s", errors[-1])
    return None
