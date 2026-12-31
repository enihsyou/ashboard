"""Opt-in Prometheus metrics for the single serving process."""

import logging
import sys
from collections.abc import Callable, Generator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from math import nan
from mmap import PAGESIZE
from os import environ
from pathlib import Path
from threading import Lock
from time import monotonic
from typing import Literal, get_args

from eltdx import MacClient
from eltdx.exceptions import PoolBusyError
from eltdx.mac.hosts import MAC_HOSTS
from fastapi import APIRouter, FastAPI
from fastapi.routing import APIRoute
from fastapi.sse import EventSourceResponse
from prometheus_client import (
    CollectorRegistry,
    Counter,
    Gauge,
    Histogram,
    Summary,
    make_asgi_app,
)
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ashboard.instruments import DOMESTIC_INDEXES, MAINLAND_MARKETS
from ashboard.models import IndexPriceSeries

enabled = environ.get("ASHBOARD_METRICS") == "1"
registry = CollectorRegistry()
_log_records = Counter(
    "ashboard_log_records_total",
    "Application log records by severity.",
    ("level",),
    registry=registry,
)


_log_reasons = Counter(
    "ashboard_log_reasons_total",
    "Warnings and errors by bounded category.",
    ("level", "component", "reason"),
    registry=registry,
)
# Only classify fixed log templates. Never export formatted messages or arguments.
_log_categories = {
    "Invalid quote for %s: %s=%s": ("quotes", "invalid_price"),
    "eltdx invalid breadth up=%d down=%d flat=%d": ("breadth", "invalid_counts"),
    "eltdx anomalies market=%s date=%s failed: %s": ("anomalies", "read_failed"),
    "eltdx %s unavailable: %s": ("tdx", "unavailable"),
    "Market collection failed: %s": ("collector", "exception"),
}


class _CountLogs(logging.Handler):
    def emit(self, record: logging.LogRecord) -> None:
        _log_records.labels(record.levelname).inc()
        if record.levelno >= logging.WARNING:
            category = _log_categories.get(str(record.msg), ("other", "other"))
            _log_reasons.labels(record.levelname, *category).inc()


_log_handler = _CountLogs()


def _keep_access_log(record: logging.LogRecord) -> bool:
    """只省略 Uvicorn 成功抓取指标的访问记录，保留抓取失败及其他请求。"""
    match record.args:
        case (_, "GET", str(path), _, 200):
            return path.partition("?")[0] != "/metrics"
        case _:
            return True


def _observe_logs() -> None:
    logging.getLogger("uvicorn.access").addFilter(_keep_access_log)
    for level in ("DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"):
        _log_records.labels(level)
    for name in ("ashboard", "uvicorn.error"):
        logger = logging.getLogger(name)
        # A metrics-only handler would suppress Python's stderr fallback.
        if not logger.hasHandlers() and logging.lastResort:
            logger.addHandler(logging.lastResort)
        logger.addHandler(_log_handler)


_http_requests = Counter(
    "ashboard_http_requests_total",
    "API responses by status class.",
    ("route", "status"),
    registry=registry,
)
_http_duration = Histogram(
    "ashboard_http_request_duration_seconds",
    "API request through final ASGI body send.",
    ("route",),
    registry=registry,
)
_http_bytes = Counter(
    "ashboard_http_response_bytes_total",
    "Encoded API response body bytes.",
    ("route",),
    registry=registry,
)
_sse_connections = Gauge(
    "ashboard_sse_connections", "Open event streams.", ("route",), registry=registry
)
_sse_events = Counter(
    "ashboard_sse_events_total",
    "Events sent, excluding keepalives.",
    ("route",),
    registry=registry,
)
_cache_lookups = Counter(
    "ashboard_cache_lookups_total",
    "Distinct keys per cache lookup by resolution path.",
    ("cache", "result"),
    registry=registry,
)
_pool_capacity = Gauge(
    "ashboard_pool_capacity",
    "Configured connection slots.",
    ("pool",),
    registry=registry,
)
_pool_in_use = Summary(
    "ashboard_pool_in_use",
    "Sampled occupied connection slots.",
    ("pool",),
    registry=registry,
)
_pool_full = Counter(
    "ashboard_pool_full_samples_total",
    "Samples with every slot occupied.",
    ("pool",),
    registry=registry,
)
_pool_queued = Counter(
    "ashboard_pool_queued_samples_total",
    "Samples with at least one waiter.",
    ("pool",),
    registry=registry,
)
_pool_waiters = Summary(
    "ashboard_pool_waiters",
    "Sampled number of requests waiting for a connection.",
    ("pool",),
    registry=registry,
)
_tdx_ready = Summary(
    "ashboard_tdx_ready_slots",
    "Sampled shared TDX slots whose TCP state is READY.",
    registry=registry,
)
_tdx_busy = Counter(
    "ashboard_tdx_pool_busy_total",
    "TDX calls rejected with PoolBusyError.",
    ("source", "op"),
    registry=registry,
)
_mac_borrows = Counter(
    "ashboard_mac_pool_borrows_total",
    "MAC loans granted immediately or after waiting for a slot.",
    ("op", "result"),
    registry=registry,
)
_mac_wait = Histogram(
    "ashboard_mac_pool_wait_duration_seconds",
    "Time from first waiting for a MAC slot until acquisition, excluding immediate loans.",
    ("op",),
    buckets=(0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 3),
    registry=registry,
)
_mac_connections = Counter(
    "ashboard_mac_node_connections_total",
    "MAC connection attempts including handshake.",
    ("node", "result"),
    registry=registry,
)
_mac_requests = Counter(
    "ashboard_mac_node_requests_total",
    "MAC command attempts on each candidate node.",
    ("op", "node", "result"),
    registry=registry,
)
_mac_duration = Histogram(
    "ashboard_mac_node_request_duration_seconds",
    "MAC command attempt duration excluding connection setup.",
    ("op", "node"),
    # Limit per-node series while retaining resolution near typical latencies and timeout.
    buckets=(0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 3),
    registry=registry,
)
_mac_transitions = Counter(
    "ashboard_mac_node_transitions_total",
    "Consecutive successful live MAC reads for the same index or anomaly market.",
    ("op", "result"),
    registry=registry,
)
_last_node: dict[str | int, str] = {}
_route_lock = Lock()
_upstream_requests = Counter(
    "ashboard_upstream_requests_total",
    "Upstream reads by operation and outcome.",
    ("source", "op", "result"),
    registry=registry,
)
_upstream_duration = Histogram(
    "ashboard_upstream_request_duration_seconds",
    "Seconds per MAC command attempt, Eastmoney mirror attempt, TDX call including client retries, or MiniMax stream.",
    ("source", "op"),
    registry=registry,
)

type Source = Literal["tdx", "tdx_trades", "mac", "eastmoney", "minimax"]
type AnomalyRead = Literal["probe", "tail", "poll", "page", "history"]
_anomaly_reads = Counter(
    "ashboard_anomaly_reads_total",
    "Successful logical MAC reads excluding transport retries.",
    ("market", "purpose"),
    registry=registry,
)
_anomaly_rows = Counter(
    "ashboard_anomaly_rows_total",
    "Raw MAC rows including overlap and probes.",
    ("market", "purpose"),
    registry=registry,
)
type AnomalyReset = Literal["empty", "revised", "different"]
_overlap_checks = Counter(
    "ashboard_anomaly_overlap_checks_total",
    "MAC overlap checks by endpoint continuity and result.",
    ("market", "node", "result"),
    registry=registry,
)
_appended = Counter(
    "ashboard_anomaly_appended_rows_total",
    "New raw rows consumed by incremental polls excluding the overlap.",
    ("market",),
    registry=registry,
)
_resets = Counter(
    "ashboard_anomaly_cursor_resets_total",
    "Lost overlap with the last row.",
    ("market", "reason"),
    registry=registry,
)
_cursor = Gauge(
    "ashboard_anomaly_cursor", "Next MAC event offset.", ("market",), registry=registry
)


def anomaly_read(market: int, purpose: AnomalyRead, rows: int) -> None:
    """记录成功读取的原始异动行，含探测、重叠行和历史翻页。"""
    if enabled:
        _anomaly_reads.labels(market, purpose).inc()
        _anomaly_rows.labels(market, purpose).inc(rows)


def anomaly_overlap(market: int, *, changed: bool, matched: bool) -> None:
    """对比重叠行的两次读取是否来自同一节点，不导出地址。"""
    if enabled:
        _overlap_checks.labels(
            market, "changed" if changed else "same", "match" if matched else "mismatch"
        ).inc()


def anomaly_appended(market: int, rows: int) -> None:
    """记录游标向前消费的原始行数，不含初始化和重新定位。"""
    if enabled and rows:
        _appended.labels(market).inc(rows)


def anomaly_reset(market: int, reason: AnomalyReset) -> None:
    """只统计重叠行失配触发的重新定位，排除首次定位。"""
    if enabled:
        _resets.labels(market, reason).inc()


def anomaly_cursor(market: int, offset: int) -> None:
    """更新该市场下次增量读取的位置。"""
    if enabled:
        _cursor.labels(market).set(offset)


_entries = Gauge(
    "ashboard_cache_entries", "Resident cache keys.", ("cache",), registry=registry
)
_points = Gauge(
    "ashboard_cache_points", "Resident chart points.", ("cache",), registry=registry
)
_payload = Gauge(
    "ashboard_cache_payload_bytes",
    "Cached payload excluding keys and containers.",
    ("cache",),
    registry=registry,
)
_statm = Path("/proc/self/statm")


def _resident_bytes() -> float:
    """Linux statm 的第二列是当前进程驻留页数，包含共享页。"""
    try:
        return int(_statm.read_bytes().split()[1]) * PAGESIZE
    except OSError as error:
        # 采样失败时仍须执行空闲清理。
        logging.getLogger(__name__).warning("Cannot read process memory: %s", error)
        return nan


Gauge(
    "ashboard_python_allocated_blocks",
    "Blocks currently allocated by CPython.",
    registry=registry,
).set_function(sys.getallocatedblocks)
_idle_blocks = Gauge(
    "ashboard_idle_python_allocated_blocks",
    "Allocated blocks at the last idle cleanup.",
    ("phase",),
    registry=registry,
)
if _statm.is_file():
    Gauge(
        "ashboard_process_resident_memory_bytes",
        "Current process resident memory.",
        registry=registry,
    ).set_function(_resident_bytes)
    _idle_rss = Gauge(
        "ashboard_idle_resident_memory_bytes",
        "Process resident memory at the last idle cleanup.",
        ("phase",),
        registry=registry,
    )
else:
    _idle_rss = None

_idle = Counter(
    "ashboard_idle_cleanup_total", "Completed idle cache cleanups.", registry=registry
)
_delay = Histogram(
    "ashboard_collector_delay_seconds",
    "Late start relative to scheduled collection.",
    ("op",),
    registry=registry,
)
_series = Counter(
    "ashboard_series_responses_total",
    "Series returned per symbol and delivery mode.",
    ("kind", "mode"),
    registry=registry,
)
_sent = Counter(
    "ashboard_series_points_total",
    "Points returned per series kind and delivery mode.",
    ("kind", "mode"),
    registry=registry,
)


# Sub-millisecond cache hits and multi-second retries share the same endpoint.
_series_buckets = (
    0.0001,
    0.0005,
    0.001,
    0.005,
    0.01,
    0.025,
    0.05,
    0.1,
    0.25,
    0.5,
    1,
    3,
    10,
)
_batch_size = Histogram(
    "ashboard_series_batch_size",
    "Distinct symbols in a validated series request.",
    ("mode",),
    buckets=(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 16, 32, 64),
    registry=registry,
)
_batch_duration = Histogram(
    "ashboard_series_batch_duration_seconds",
    "Series reads and cursor processing before HTTP response serialization.",
    ("mode",),
    buckets=_series_buckets,
    registry=registry,
)
_stock_duration = Histogram(
    "ashboard_series_stock_duration_seconds",
    "Wall time per stock minute read including cache hits and shared waits.",
    ("mode",),
    buckets=_series_buckets,
    registry=registry,
)
_stock_serial = Histogram(
    "ashboard_series_stock_serial_seconds",
    "Sum minus longest read for batches with at least two stock reads.",
    ("mode",),
    buckets=_series_buckets,
    registry=registry,
)
_work_duration = Summary(
    "ashboard_series_work_duration_seconds",
    "Wall time spent on in-memory minute codecs and cursor fingerprints.",
    ("stage", "kind"),
    registry=registry,
)
_work_points = Counter(
    "ashboard_series_work_points_total",
    "Points processed by minute codecs and cursor fingerprints.",
    ("stage", "kind"),
    registry=registry,
)
_index_revisions = Counter(
    "ashboard_index_prefix_revisions_total",
    "Same-day changes to an index curve excluding the previous final point, once per field per update.",
    ("field",),
    registry=registry,
)
_index_values = ("price", "high", "low", "amount", "leading_value", "momentum")


def index_revisions(previous: IndexPriceSeries, current: IndexPriceSeries) -> None:
    """对齐上一帧游标保留的历史点。时间轴错位时不比较不同分钟的值。"""
    if not enabled or previous.trade_date != current.trade_date:
        return
    count = max(0, len(previous.points) - 1)
    if len(current.points) < len(previous.points):
        _index_revisions.labels("time").inc()
        return
    fields: set[str] = set()
    for i in range(count):
        old, new = previous.points[i], current.points[i]
        if old.time != new.time:
            _index_revisions.labels("time").inc()
            return
        if old != new:
            fields.update(
                k for k in _index_values if getattr(old, k) != getattr(new, k)
            )
    for field in fields:
        _index_revisions.labels(field).inc()


@dataclass(slots=True)
class SeriesBatch:
    """逐批统计实际串行读取的股票，排除直接使用归档的曲线和批量读取的 ETF。"""

    mode: str
    reads: int = 0
    total: float = 0
    longest: float = 0

    @contextmanager
    def stock(self) -> Generator[None]:
        """计入单只股票取分时的等待，含共享读取和上游失败。"""
        if not enabled:
            yield
            return
        started = monotonic()
        try:
            yield
        finally:
            elapsed = monotonic() - started
            self.reads += 1
            self.total += elapsed
            self.longest = max(self.longest, elapsed)
            _stock_duration.labels(self.mode).observe(elapsed)


@contextmanager
def series_batch(live: bool, size: int) -> Generator[SeriesBatch]:
    """计量通过参数校验后的整批处理，含失败前已经执行的读取。"""
    batch = SeriesBatch("live" if live else "review")
    if not enabled:
        yield batch
        return
    started = monotonic()
    try:
        yield batch
    finally:
        _batch_duration.labels(batch.mode).observe(monotonic() - started)
        _batch_size.labels(batch.mode).observe(size)
        if batch.reads >= 2:
            _stock_serial.labels(batch.mode).observe(batch.total - batch.longest)


@contextmanager
def series_work(
    stage: Literal["encode", "decode", "fingerprint"], kind: str, points: int
) -> Generator[None]:
    """按实际处理的前缀或完整曲线计量，避免为遥测再次编码或遍历点。"""
    if not enabled:
        yield
        return
    started = monotonic()
    yield
    elapsed = monotonic() - started
    _work_duration.labels(stage, kind).observe(elapsed)
    _work_points.labels(stage, kind).inc(points)


def observe_cache(
    name: str,
    entries: Callable[[], int],
    points: Callable[[], int] | None = None,
    *,
    payload_bytes: Callable[[], int] | None = None,
) -> None:
    """绑定进程内常驻缓存，抓取时只读数量，不持有临时数据源。"""
    _entries.labels(name).set_function(entries)
    if points is not None:
        _points.labels(name).set_function(points)
    if payload_bytes is not None:
        _payload.labels(name).set_function(payload_bytes)


def _idle_memory(phase: Literal["before", "after"]) -> None:
    _idle_blocks.labels(phase).set(sys.getallocatedblocks())
    if _idle_rss is not None:
        _idle_rss.labels(phase).set(_resident_bytes())


@contextmanager
def idle_cleanup() -> Generator[None]:
    """记录最近一次空闲清理前后的内存，只累计已完成的清理。"""
    if not enabled:
        yield
        return
    _idle_memory("before")
    yield
    _idle_memory("after")
    _idle.inc()


@dataclass(frozen=True, slots=True)
class PoolUsage:
    """共享池在同一时刻的槽位与排队数，只有 TDX 公开 TCP 就绪状态。"""

    capacity: int
    busy: int = 0
    waiting: int = 0
    ready: int = 0


def sample_pool(name: Literal["mac", "tdx"], usage: PoolUsage) -> None:
    """记录一次连接池快照。满载和排队可能同时发生，分别按采样次数计算占比。"""
    _pool_capacity.labels(name).set(usage.capacity)
    _pool_in_use.labels(name).observe(usage.busy)
    _pool_waiters.labels(name).observe(usage.waiting)
    _pool_full.labels(name).inc(int(usage.busy == usage.capacity))
    _pool_queued.labels(name).inc(int(usage.waiting > 0))
    if name == "tdx":
        _tdx_ready.observe(usage.ready)


def mac_borrow(wait: float | None) -> None:
    """按实际获得的连接计一次。未等待传 None，重复唤醒合并为一次等待。"""
    if not enabled:
        return
    op = _operation.get()
    _mac_borrows.labels(op, "immediate" if wait is None else "waited").inc()
    if wait is not None:
        _mac_wait.labels(op).observe(wait)


@contextmanager
def mac_connection(node: int) -> Generator[None]:
    """按候选顺序记录一次建连与握手结果，不导出地址。"""
    if not enabled:
        yield
        return
    result = "error"
    try:
        yield
        result = "success"
    finally:
        _mac_connections.labels(node, result).inc()


def mac_route(client: MacClient, key: str | int) -> None:
    """用重试成功后的节点比较同一指数或市场，排除复盘和历史回读。"""
    if not enabled:
        return
    op = _operation.get()
    if not (
        (op == "index_charts" and key in DOMESTIC_INDEXES)
        or (op == "anomalies" and key in MAINLAND_MARKETS)
    ):
        return
    host = client.host
    with _route_lock:
        previous = _last_node.get(key)
        _last_node[key] = host
    if previous is not None:
        _mac_transitions.labels(op, "same" if previous == host else "changed").inc()


def collector_delay(op: str, seconds: float) -> None:
    """记录采集实际开始比计划晚的秒数，提前唤醒按零计。"""
    if enabled:
        _delay.labels(op).observe(max(0, seconds))


def series_response(
    kind: str, cursor: str | None, offset: int | None, points: int
) -> None:
    """按单条序列统计增量、无游标全量、游标失效回退和空结果。"""
    if not enabled:
        return
    if not points:
        mode = "empty"
    elif offset is not None:
        mode = "delta"
    else:
        mode = "fallback" if cursor else "full"
    _series.labels(kind, mode).inc()
    _sent.labels(kind, mode).inc(points)


_operation = ContextVar[str]("upstream_op", default="other")
# Seed only routes that use each source. Never label by instrument or command.
_operations: dict[Source, tuple[str, ...]] = {
    "tdx": (
        "index_quotes",
        "breadth_counts",
        "market_history",
        "index_charts",
        "anomalies",
        "stock_minutes",
        "stock_candles",
        "stock_quotes",
        "stock_catalog",
        "etf_series",
        "etf_broad",
        "review",
        "distribution",
        "anomaly_history",
        "limits",
        "turnover",
    ),
    "tdx_trades": ("price_profile", "review"),
    "mac": (
        "preconnect",
        "index_charts",
        "index_funding",
        "rankings",
        "anomalies",
        "etf_catalog",
        "review",
        "anomaly_history",
    ),
    "eastmoney": ("funding", "overseas", "stock_candles", "review"),
    "minimax": ("speech",),
}

type Cache = Literal[
    "price_profile",
    "review",
    "etf_activity",
    "etf_roster",
    "etf_catalog",
    "etf_broad",
    "etf_series",
    "stock_minutes",
    "stock_candles",
    "speech",
    "stock_catalog",
    "breadth_distribution",
    "daily_flow",
]
type Lookup = Literal["memory", "disk", "wait", "refresh", "load"]


def _prepare_http(path: str) -> None:
    for status in ("2xx", "3xx", "4xx", "5xx"):
        _http_requests.labels(path, status)
    _http_duration.labels(path)
    _http_bytes.labels(path)


def _prepare_pools() -> None:
    """预建低频等待、拒绝、换节点和握手失败序列，首个事件可从零计算增量。"""
    for source in ("tdx", "tdx_trades"):
        for op in _operations[source]:
            _tdx_busy.labels(source, op)
    for op in ("index_charts", "anomalies"):
        for result in ("same", "changed"):
            _mac_transitions.labels(op, result)
    for op in _operations["mac"]:
        _mac_borrows.labels(op, "immediate")
        _mac_borrows.labels(op, "waited")
        _mac_wait.labels(op)
    for node in range(1, len(MAC_HOSTS) + 1):
        for result in ("success", "error"):
            _mac_connections.labels(node, result)
        for op in _operations["mac"]:
            _mac_requests.labels(op, node, "success")
            _mac_requests.labels(op, node, "error")
            _mac_duration.labels(op, node)


def install(app: FastAPI, routers: tuple[APIRouter, ...]) -> None:
    """为开启监控的应用安装指标采集，按路由模板预建空闲序列。"""
    # Seed idle series so even the first request after a scrape contributes to rate().
    _observe_logs()
    _prepare_pools()

    for market in MAINLAND_MARKETS:
        _appended.labels(market)
        for node in ("same", "changed"):
            for result in ("match", "mismatch"):
                _overlap_checks.labels(market, node, result)
        for reason in get_args(AnomalyReset.__value__):
            _resets.labels(market, reason)
        _cursor.labels(market)
        for purpose in get_args(AnomalyRead.__value__):
            _anomaly_reads.labels(market, purpose)
            _anomaly_rows.labels(market, purpose)
    for component, reason in (*_log_categories.values(), ("other", "other")):
        for level in ("WARNING", "ERROR", "CRITICAL"):
            _log_reasons.labels(level, component, reason)
    for mode in ("live", "review"):
        _batch_size.labels(mode)
        _batch_duration.labels(mode)
        _stock_duration.labels(mode)
        _stock_serial.labels(mode)
    for field in ("time", *_index_values):
        _index_revisions.labels(field)
    for stage in ("encode", "decode"):
        _work_duration.labels(stage, "price")
        _work_points.labels(stage, "price")
    for kind in ("price", "index", "overseas", "breadth", "turnover", "funding", "etf"):
        _work_duration.labels("fingerprint", kind)
        _work_points.labels("fingerprint", kind)
        for mode in ("empty", "delta", "fallback", "full"):
            _series.labels(kind, mode)
            _sent.labels(kind, mode)
    _prepare_http("unmatched")
    for router in routers:
        for route in router.routes:
            if not isinstance(route, APIRoute):
                continue
            _prepare_http(route.path)
            if route.response_class is EventSourceResponse:
                _sse_connections.labels(route.path)
                _sse_events.labels(route.path)
    for source, operations in _operations.items():
        for op in operations:
            _upstream_requests.labels(source, op, "success")
            _upstream_requests.labels(source, op, "error")
            _upstream_duration.labels(source, op)
    for cache in get_args(Cache.__value__):
        for result in get_args(Lookup.__value__):
            _cache_lookups.labels(cache, result)
    app.add_middleware(_ObserveAPI)
    app.add_route("/metrics", make_asgi_app(registry), methods=["GET"])


class _ObserveAPI:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)

        started = monotonic()
        status = 500
        size = 0
        stream: str | None = None

        async def observe(message: Message) -> None:
            nonlocal status, size, stream
            await send(message)
            if message["type"] == "http.response.start":
                status = message["status"]
                if any(
                    name == b"content-type" and value.startswith(b"text/event-stream")
                    for name, value in message["headers"]
                ):
                    stream = scope["route"].path
                    _sse_connections.labels(stream).inc()
            elif message["type"] == "http.response.body":
                body = message.get("body", b"")
                if stream is None:
                    size += len(body)
                # FastAPI sends one event per chunk, with separate comment pings.
                elif body.startswith((b"event:", b"data:")):
                    _sse_events.labels(stream).inc()

        try:
            await self.app(scope, receive, observe)
        finally:
            if stream is not None:
                _sse_connections.labels(stream).dec()
            else:
                route = getattr(scope.get("route"), "path", "unmatched")
                _http_duration.labels(route).observe(monotonic() - started)
                _http_requests.labels(route, f"{status // 100}xx").inc()
                _http_bytes.labels(route).inc(size)


def cache_lookup(cache: Cache, result: Lookup, count: int = 1) -> None:
    """按键数记录缓存访问，批量请求传入对应结果的键数。"""
    if enabled and count:
        _cache_lookups.labels(cache, result).inc(count)


@contextmanager
def upstream_op(op: str) -> Generator[None]:
    """为当前业务入口及其子任务标注固定操作名，退出时恢复外层入口。"""
    with _operation.set(op):
        yield


@contextmanager
def upstream(source: Source, *, mac_node: int | None = None) -> Generator[None]:
    """累计上游调用耗时与成败，MAC 命令传入从 1 开始的节点序号。路由错误转换用 api.shared.upstream。"""
    if not enabled:
        yield
        return
    op = _operation.get()
    started = monotonic()
    result = "error"
    try:
        yield
        result = "success"
    except PoolBusyError:
        if source in ("tdx", "tdx_trades"):
            _tdx_busy.labels(source, op).inc()
        raise
    finally:
        elapsed = monotonic() - started
        _upstream_duration.labels(source, op).observe(elapsed)
        _upstream_requests.labels(source, op, result).inc()
        if mac_node is not None:
            _mac_requests.labels(op, mac_node, result).inc()
            _mac_duration.labels(op, mac_node).observe(elapsed)
