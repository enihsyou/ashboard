"""Opt-in Prometheus metrics for the single serving process."""

import logging
from collections.abc import Generator
from contextlib import contextmanager
from contextvars import ContextVar
from os import environ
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
    make_asgi_app,
)
from starlette.types import ASGIApp, Message, Receive, Scope, Send

enabled = environ.get("ASHBOARD_METRICS") == "1"
registry = CollectorRegistry()
_log_records = Counter(
    "ashboard_log_records_total",
    "Application log records by severity.",
    ("level",),
    registry=registry,
)


class _CountLogs(logging.Handler):
    def emit(self, record: logging.LogRecord) -> None:
        _log_records.labels(record.levelname).inc()


_log_handler = _CountLogs()


def _observe_logs() -> None:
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
