import logging
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from http.client import HTTPException
from math import isfinite
from threading import Lock
from time import monotonic
from typing import Any

from ashboard.http import get_json
from ashboard.models import FlowPoint, FlowValues, Funding
from ashboard.schedule import MAINLAND, SHANGHAI
from ashboard.sources.totals import market_feed

log = logging.getLogger(__name__)
REFERER = "https://quote.eastmoney.com/"
# The standard /api/qt route has been refusing trends2 while the anonymous
# web guest route keeps working, so use the guest routes on both hosts.
GUEST_ROUTES = (
    "https://push2.eastmoney.com/webguest/api/qt/stock",
    "https://pushguest.eastmoney.com/webguest/api/qt/stock",
)
TRENDS_ROUTES = tuple(f"{route}/trends2/get" for route in GUEST_ROUTES)
FLOW_QUERY = (
    "fflow/kline/get?lmt=0&klt=1&secid=1.000001&secid2=0.399001"
    "&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56"
    "&ut=b2884a393a59ad64002292a3e90d46a5"
)
# push2his has no /webguest route and /webguest daykline only returns the latest
# session, so historical daily closes use push2his with a mirror fallback and an
# in-memory cache (60 trading days covers the 50-day review window in one fetch).
DAILY_FLOW_ROUTES = (
    "https://push2his.eastmoney.com/api/qt/stock",
    "https://33.push2his.eastmoney.com/api/qt/stock",
)
DAILY_FLOW_QUERY = (
    "fflow/daykline/get?lmt=60&klt=101&secid=1.000001&secid2=0.399001"
    "&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56"
    "&ut=b2884a393a59ad64002292a3e90d46a5"
)
_flow_lock = Lock()
_flow_cooldown_until = 0.0
_daily_flow_lock = Lock()
_daily_flow_cache: dict[date, FlowValues] = {}
_daily_flow_cooldown_until = 0.0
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
    amounts: dict[datetime, float] = field(default_factory=dict)


def _parse(payload: dict[str, Any]) -> Trends | None:
    try:
        if payload.get("rc") != 0 or not (data := payload.get("data")):
            return None
        previous = float(data["preClose"])
        decimals = int(data["decimal"])
        if not isfinite(previous) or previous <= 0:
            return None
        rows = []
        amounts = {}
        for line in data["trends"]:
            fields = line.split(",")
            stamp, _, close, *_ = fields
            price = float(close)
            if isfinite(price) and price > 0:
                # Eastmoney already reports overseas markets in Beijing time.
                minute = datetime.strptime(stamp, "%Y-%m-%d %H:%M").replace(
                    tzinfo=SHANGHAI
                )
                rows.append((minute, price))
                if (
                    data.get("code") == "HSTECH"
                    and len(fields) > 6
                    and fields[6] != "-"
                ):
                    amount = float(fields[6])
                    if isfinite(amount) and amount >= 0:
                        amounts[minute] = amount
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
            amounts,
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


def read_trends(secid: str) -> Trends | None:
    global _cooldown_until
    if _cooldown_until:
        if monotonic() < _cooldown_until:
            return None
        _cooldown_until = 0
        log.warning("东方财富分时冷却结束，恢复请求")

    suffix = f"?{TRENDS_QUERY}&secid={secid}"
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


def _parse_flow_values(fields: list[str]) -> FlowValues | None:
    main, small, medium, large, super_large = map(Decimal, fields)
    if (
        not all(map(isfinite, (main, small, medium, large, super_large)))
        or main != large + super_large
    ):
        return None
    return FlowValues(
        main_net=float(main),
        small_net=float(small),
        medium_net=float(medium),
        large_net=float(large),
        super_large_net=float(super_large),
    )


def _parse_flow(
    payload: dict[str, Any], trade_date: date, now: datetime
) -> Funding | None:
    try:
        if payload.get("rc") != 0 or not (data := payload.get("data")):
            return None
        rows = data["klines"]
        if not isinstance(rows, list):
            return None
        amounts: dict[datetime, FlowPoint] = {}
        for row in rows:
            raw_time, *fields = row.split(",")
            stamp = datetime.strptime(raw_time, "%Y-%m-%d %H:%M").replace(
                tzinfo=SHANGHAI
            )
            if stamp.date() != trade_date or stamp > now + timedelta(minutes=1):
                continue
            values = _parse_flow_values(fields)
            if values is None:
                return None
            amounts[stamp] = FlowPoint(
                time=stamp.strftime("%H:%M"),
                **values.model_dump(),
            )
    except (AttributeError, InvalidOperation, KeyError, TypeError, ValueError):
        return None

    stamps = sorted(amounts)
    feed = market_feed(now, stamps[-1] if stamps else None)
    if not stamps:
        return Funding(feed=feed, source="东方财富")
    return Funding(
        feed=feed,
        source="东方财富",
        current=FlowValues(**amounts[stamps[-1]].model_dump(exclude={"time"})),
        points=[amounts[stamp] for stamp in stamps],
    )


def _parse_daily_flow(
    payload: dict[str, Any], now: datetime
) -> dict[date, FlowValues] | None:
    try:
        if payload.get("rc") != 0 or not (data := payload.get("data")):
            return None
        rows = data["klines"]
        if not isinstance(rows, list):
            return None
        days: dict[date, FlowValues] = {}
        for row in rows:
            raw_day, *fields = row.split(",")
            day = date.fromisoformat(raw_day)
            if day > now.date() or (
                day == now.date() and now.time() < MAINLAND.afternoon.end
            ):
                continue
            values = _parse_flow_values(fields)
            if values is None:
                return None
            days[day] = values
    except (AttributeError, InvalidOperation, KeyError, TypeError, ValueError):
        return None
    return days


def read_market_flow(trade_date: date, now: datetime) -> Funding | None:
    global _flow_cooldown_until
    with _flow_lock:
        if monotonic() < _flow_cooldown_until:
            return None
        for route in GUEST_ROUTES:
            try:
                payload = get_json(f"{route}/{FLOW_QUERY}", referer=REFERER)
            except (OSError, EOFError, HTTPException) as error:
                if route == GUEST_ROUTES[-1]:
                    _flow_cooldown_until = monotonic() + 300
                    log.warning(
                        "东方财富大盘资金全部路径不可用，暂停请求 5 分钟：%s", error
                    )
                continue
            except ValueError:
                return None
            return _parse_flow(payload, trade_date, now)
    return None


def read_daily_market_flow(trade_date: date, now: datetime) -> FlowValues | None:
    global _daily_flow_cooldown_until
    with _daily_flow_lock:
        if (cached := _daily_flow_cache.get(trade_date)) is not None:
            return cached
        if monotonic() < _daily_flow_cooldown_until:
            return None
        for route in DAILY_FLOW_ROUTES:
            try:
                payload = get_json(f"{route}/{DAILY_FLOW_QUERY}", referer=REFERER)
            except (OSError, EOFError, HTTPException) as error:
                if route == DAILY_FLOW_ROUTES[-1]:
                    _daily_flow_cooldown_until = monotonic() + 300
                    log.warning(
                        "东方财富大盘日线资金全部路径不可用，暂停请求 5 分钟：%s",
                        error,
                    )
                continue
            except ValueError:
                return None
            days = _parse_daily_flow(payload, now)
            if days is None:
                return None
            _daily_flow_cache.clear()
            _daily_flow_cache.update(days)
            result = _daily_flow_cache.get(trade_date)
            if result is None:
                _daily_flow_cooldown_until = monotonic() + 300
            return result
    return None
