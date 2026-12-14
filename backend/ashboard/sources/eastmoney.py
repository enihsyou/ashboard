import logging
from dataclasses import dataclass
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from http.client import HTTPException, IncompleteRead
from math import isfinite
from ssl import SSLEOFError
from time import monotonic
from urllib.error import URLError

from ashboard.http import get_json
from ashboard.schedule import SHANGHAI

log = logging.getLogger(__name__)
TRENDS = (
    "https://push2his.eastmoney.com/api/qt/stock/trends2/get"
    "?fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f52,f53,f54,f55,f56,f57,f58"
    "&ndays=1&iscr=0"
)
_cooldown_until = 0.0


@dataclass(frozen=True)
class Trends:
    previous: float
    rows: list[tuple[datetime, float]]
    change: float
    change_pct: float


def read_trends(symbol: str) -> Trends | None:
    global _cooldown_until
    if _cooldown_until:
        if monotonic() < _cooldown_until:
            return None
        _cooldown_until = 0
        log.warning("东方财富分时冷却结束，恢复请求")

    try:
        payload = get_json(
            f"{TRENDS}&secid=100.{symbol}", referer="https://quote.eastmoney.com/"
        )
        if payload["rc"] != 0 or not (data := payload["data"]):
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
    except (OSError, EOFError, HTTPException) as error:
        reason = error.reason if isinstance(error, URLError) else error
        if isinstance(
            reason,
            (ConnectionError, TimeoutError, EOFError, SSLEOFError, IncompleteRead),
        ):
            _cooldown_until = monotonic() + 300
            log.warning("东方财富分时断连，暂停请求 5 分钟：%s", reason)
    except (
        InvalidOperation,
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
        OverflowError,
    ):
        return None
    return None
