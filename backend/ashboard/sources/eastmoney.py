import logging
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from dataclasses import dataclass, field
from datetime import date, datetime
from math import isclose, isfinite
from threading import Lock
from typing import Any

from ashboard.calendar import (
    MAINLAND,
    SHANGHAI,
    mainland_bar_time,
    minute_label,
    minute_of_day,
    order_sample_time,
)
from ashboard.constants import DAILY_COUNT, DAILY_FLOW_DAYS, MINUTE
from ashboard.http import MirrorJsonClient
from ashboard.instruments import DOMESTIC_INDEXES
from ashboard.metrics import cache_lookup, upstream_op
from ashboard.models import (
    Candle,
    FlowPoint,
    FlowValues,
    Funding,
    FundingState,
    IndexOrders,
)
from ashboard.sources.totals import market_feed

log = logging.getLogger(__name__)
FLOW_TOLERANCE = 0.0001  # Below one cent, allows binary rounding in large yuan sums.
REFERER = "https://quote.eastmoney.com/"
# The standard /api/qt route has been refusing trends2 while the anonymous
# web guest route keeps working, so use the guest routes on both hosts.
GUEST_ROUTES = (
    "https://push2.eastmoney.com/webguest/api/qt/stock",
    "https://pushguest.eastmoney.com/webguest/api/qt/stock",
)
TRENDS_ROUTES = tuple(f"{route}/trends2/get" for route in GUEST_ROUTES)
MARKET_IDS = "1.000001&secid2=0.399001"
HS300 = "sh000300"
INDEX_IDS = {
    f"{int(symbol.startswith('sh'))}.{symbol[2:]}": symbol
    for symbol in (*DOMESTIC_INDEXES, HS300)
}
ORDERS_QUERY = (
    f"/get?secids={','.join(INDEX_IDS)}&fltt=2"
    "&fields=f12,f13,f6,f64,f65,f70,f71,f124&ut=b2884a393a59ad64002292a3e90d46a5"
)
FLOW_QUERY = (
    "fflow/kline/get?lmt=0&klt=1&secid={secid}"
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
    f"fflow/daykline/get?lmt={DAILY_FLOW_DAYS}&klt=101&secid={MARKET_IDS}"
    "&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56"
    "&ut=b2884a393a59ad64002292a3e90d46a5"
)
TRENDS_QUERY = (
    "fields1=f1,f2,f3,f4,f5,f6,f7,f8,f14"
    "&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ndays=1&iscr=0"
)
_trends = MirrorJsonClient(
    "东方财富分时", TRENDS_ROUTES, referer=REFERER, retry_invalid=True
)
_flow = MirrorJsonClient("东方财富大盘资金", GUEST_ROUTES, referer=REFERER)
_hs300 = MirrorJsonClient("东方财富沪深 300 资金", GUEST_ROUTES, referer=REFERER)
_orders = MirrorJsonClient(
    "东方财富指数大单",
    tuple(route.removesuffix("stock") + "ulist.np" for route in GUEST_ROUTES),
    referer=REFERER,
)
_daily_flow = MirrorJsonClient(
    "东方财富大盘日线资金", DAILY_FLOW_ROUTES, referer=REFERER
)
_candles = MirrorJsonClient("东方财富指数日 K", DAILY_FLOW_ROUTES, referer=REFERER)
_daily_flow_lock = Lock()
_daily_flow_cache: dict[date, FlowValues] = {}


@dataclass(frozen=True)
class Trends:
    previous: float
    rows: list[tuple[datetime, float]]
    amounts: dict[datetime, float] = field(default_factory=dict)
    periods: list[dict[str, int]] | None = None


def _data(payload: dict[str, Any]) -> dict[str, Any]:
    if payload["rc"] != 0 or not isinstance(payload["data"], dict):
        raise ValueError(f"rc={payload['rc']}, expected data object")
    return payload["data"]


def read_trends(secid: str) -> Trends | None:
    """读取东方财富原始分时，时间已是北京时间。按境外交易时段过滤用 read_apac_quote。"""

    def parse(payload: dict[str, Any]) -> Trends:
        data = _data(payload)
        previous = float(data["preClose"])
        if not isfinite(previous) or previous <= 0:
            raise ValueError(f"invalid preClose={previous}")
        rows = []
        amounts = {}
        for line in data["trends"]:
            fields = line.split(",")
            stamp, _, close, *_ = fields
            price = float(close)
            if not isfinite(price) or price <= 0:
                log.warning("东方财富分时 %s %s invalid price=%s", secid, stamp, price)
                continue
            # Eastmoney already reports overseas markets in Beijing time.
            minute = datetime.strptime(stamp, "%Y-%m-%d %H:%M").replace(tzinfo=SHANGHAI)
            rows.append((minute, price))
            if data.get("code") == "HSTECH" and len(fields) > 6 and fields[6] != "-":
                amount = float(fields[6])
                if isfinite(amount) and amount >= 0:
                    amounts[minute] = amount
                else:
                    log.warning(
                        "东方财富分时 %s %s invalid amount=%s", secid, stamp, amount
                    )
        if not rows:
            raise ValueError("no valid prices")
        periods = data.get("tradePeriods")
        return Trends(
            previous,
            rows,
            amounts,
            periods.get("periods") if isinstance(periods, dict) else None,
        )

    return _trends.read(secid, f"?{TRENDS_QUERY}&secid={secid}", parse)


@upstream_op("stock_candles")
def read_index_candles(secid: str) -> list[Candle] | None:
    def parse(payload: dict[str, Any]) -> list[Candle]:
        result = []
        for line in _data(payload)["klines"]:
            stamp, opening, close, high, low, *_ = line.split(",")
            values = tuple(map(float, (opening, close, high, low)))
            if not all(isfinite(v) and v > 0 for v in values):
                raise ValueError(f"invalid daily candle for {secid} on {stamp}")
            result.append(
                Candle(
                    date=date.fromisoformat(stamp),
                    open=values[0],
                    close=values[1],
                    high=values[2],
                    low=values[3],
                )
            )
        return result

    path = (
        f"/kline/get?secid={secid}&klt=101&fqt=0&end=20500101&lmt={DAILY_COUNT}"
        "&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55"
    )
    return _candles.read(secid, path, parse)


def _flow_rows(payload: dict[str, Any]) -> list[str]:
    rows = _data(payload)["klines"]
    if not isinstance(rows, list):
        raise ValueError("expected klines array")
    return rows


def _flow_values(fields: list[str]) -> FlowValues:
    main, small, medium, large, super_large = map(float, fields)
    if not all(map(isfinite, (main, small, medium, large, super_large))):
        raise ValueError(f"non-finite flow values {fields}")
    if not isclose(main, large + super_large, rel_tol=0, abs_tol=FLOW_TOLERANCE):
        raise ValueError(
            f"main net {main} differs from large {large} + super large {super_large}"
        )
    return FlowValues(
        main_net=main,
        small_net=small,
        medium_net=medium,
        large_net=large,
        super_large_net=super_large,
    )


def read_market_flow(
    trade_date: date, now: datetime, *, hs300: bool = False
) -> Funding | None:
    """读取市场或沪深 300 的单条分时资金流，合并看板数据用 read_dashboard_flow。"""
    client, secid = (_hs300, "1.000300") if hs300 else (_flow, MARKET_IDS)

    def parse(payload: dict[str, Any]) -> Funding:
        if hs300 and _data(payload)["code"] != HS300[2:]:
            raise ValueError("unexpected CSI 300 response")
        amounts: dict[datetime, FlowValues] = {}
        for row in _flow_rows(payload):
            raw_time, *fields = row.split(",")
            stamp = mainland_bar_time(
                datetime.strptime(raw_time, "%Y-%m-%d %H:%M").replace(tzinfo=SHANGHAI)
            )
            if (
                stamp is not None
                and stamp.date() == trade_date
                and stamp <= now + MINUTE
            ):
                amounts[stamp] = _flow_values(fields)
        last = max(amounts, default=None)
        return Funding(
            state=FundingState(
                feed=market_feed(now, last), current=amounts[last] if last else None
            ),
            points=[
                FlowPoint(time=stamp.strftime("%H:%M"), market=amounts[stamp])
                for stamp in sorted(amounts)
            ],
        )

    return client.read(str(trade_date), "/" + FLOW_QUERY.format(secid=secid), parse)


def _read_orders(day: date, now: datetime) -> dict[str, dict[str, IndexOrders]] | None:
    def parse(payload: dict[str, Any]) -> dict[str, dict[str, IndexOrders]]:
        samples: dict[str, dict[str, IndexOrders]] = {}
        for row in _data(payload)["diff"]:
            try:
                symbol = INDEX_IDS[f"{row['f13']}.{row['f12']}"]
                stamp = datetime.fromtimestamp(int(row["f124"]), SHANGHAI)
                if stamp.date() != day or stamp > now + MINUTE:
                    continue
                clock = order_sample_time(stamp)
                if clock is None:
                    continue
                amount, super_in, super_out, large_in, large_out = values = [
                    float(row[k]) for k in ("f6", "f64", "f65", "f70", "f71")
                ]
                if not all(isfinite(v) and v >= 0 for v in values) or not amount:
                    raise ValueError("invalid order totals")
                label = minute_label(minute_of_day(clock) + int(clock.second > 0))
                samples.setdefault(label, {})[symbol] = IndexOrders(
                    amount=amount,
                    inflow=super_in + large_in,
                    outflow=super_out + large_out,
                    sampled_at=minute_of_day(clock) * 60 + clock.second,
                )
            except (KeyError, ValueError, TypeError, OverflowError, OSError) as error:
                log.warning("东方财富指数大单数据无效 %r", error)
        return samples

    return _orders.read(str(day), ORDERS_QUERY, parse)


@dataclass
class PendingOrders:
    """A quote can belong to a minute that the net-flow feed hasn't published yet."""

    day: date | None = None
    samples: dict[str, dict[str, IndexOrders]] = field(default_factory=dict)

    def collect(self, day: date, rows: dict[str, dict[str, IndexOrders]]) -> None:
        """按分钟和指数保留最新大单样本，换日时清空旧样本。"""
        if self.day != day:
            self.day = day
            self.samples.clear()
        for label, observations in rows.items():
            pending = self.samples.setdefault(label, {})
            for symbol, sample in observations.items():
                if (
                    symbol not in pending
                    or pending[symbol].sampled_at <= sample.sampled_at
                ):
                    pending[symbol] = sample


def read_dashboard_flow(
    day: date, now: datetime, pending: PendingOrders | None = None
) -> Funding | None:
    """以市场资金流为准对齐指数数据。连续采集时复用 pending 暂存尚未匹配的大单。"""
    with ThreadPoolExecutor(max_workers=2) as pool:
        index = pool.submit(copy_context().run, read_market_flow, day, now, hs300=True)
        orders = pool.submit(copy_context().run, _read_orders, day, now)
        market = read_market_flow(day, now)
    pending = pending or PendingOrders()
    pending.collect(day, orders.result() or {})
    hs300 = index.result()
    if not market or not market.points:
        return market
    amounts = {p.time: p.market.main_net for p in hs300.points} if hs300 else {}
    for point in market.points:
        point.hs300_net = amounts.get(point.time)
        point.index_orders = pending.samples.pop(point.time, None)
    return market


def cached_flow_days() -> int:
    """统计内存中的资金流交易日数，抓取时不等待在途网络请求。"""
    return len(_daily_flow_cache)


def read_daily_market_flow(trade_date: date, now: datetime) -> FlowValues | None:
    """读取并缓存已收盘的全市场资金流总额，供复盘缺少收盘点时使用。"""

    def parse(payload: dict[str, Any]) -> dict[date, FlowValues]:
        days = {}
        for row in _flow_rows(payload):
            raw_day, *fields = row.split(",")
            day = date.fromisoformat(raw_day)
            if MAINLAND.is_closed_day(day, now):
                days[day] = _flow_values(fields)
        return days

    waiting = _daily_flow_lock.locked()
    with _daily_flow_lock:
        if (cached := _daily_flow_cache.get(trade_date)) is not None:
            cache_lookup("daily_flow", "wait" if waiting else "memory")
            return cached
        cache_lookup("daily_flow", "load")
        days = _daily_flow.read(str(trade_date), f"/{DAILY_FLOW_QUERY}", parse)
        if days is None:
            return None
        _daily_flow_cache.clear()
        _daily_flow_cache.update(days)
        if trade_date not in days:
            _daily_flow.pause(str(trade_date), "requested close absent")
        return days.get(trade_date)
