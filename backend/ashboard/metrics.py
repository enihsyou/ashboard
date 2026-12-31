"""Opt-in Prometheus metrics for the single serving process."""

import logging
import sys
from collections.abc import Callable, Generator
from contextlib import contextmanager
from contextvars import ContextVar
from math import nan
from mmap import PAGESIZE
from os import environ
from pathlib import Path
from time import monotonic
from typing import Literal, get_args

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

from ashboard.instruments import MAINLAND_MARKETS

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


def sample_pool(
    name: Literal["mac", "tdx"], capacity: int, usage: tuple[int, int]
) -> None:
    """记录一次连接池快照。满载和排队可能同时发生，分别按采样次数计算占比。"""
    busy, waiting = usage
    _pool_capacity.labels(name).set(capacity)
    _pool_in_use.labels(name).observe(busy)
    _pool_full.labels(name).inc(int(busy == capacity))
    _pool_queued.labels(name).inc(int(waiting > 0))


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


def install(app: FastAPI, routers: tuple[APIRouter, ...]) -> None:
    """为开启监控的应用安装指标采集，按路由模板预建空闲序列。"""
    # Seed idle series so even the first request after a scrape contributes to rate().
    _observe_logs()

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
    for kind in ("price", "index", "overseas", "breadth", "turnover", "funding", "etf"):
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
def upstream(source: Source) -> Generator[None]:
    """记录一次上游调用的耗时与成败，异常继续向外传播。路由错误转换用 api.shared.upstream。"""
    if not enabled:
        yield
        return
    op = _operation.get()
    started = monotonic()
    result = "error"
    try:
        yield
        result = "success"
    finally:
        _upstream_duration.labels(source, op).observe(monotonic() - started)
        _upstream_requests.labels(source, op, result).inc()
