import asyncio
import logging
from datetime import date
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from fastapi import APIRouter, FastAPI
from fastapi.sse import EventSourceResponse, ServerSentEvent
from fastapi.testclient import TestClient

from ashboard import metrics
from ashboard.api import shared
from ashboard.api.profile_response import profile_response
from ashboard.app import create_app
from ashboard.instruments import APAC_SYMBOLS
from ashboard.models import MinutePricePoint, PriceDay
from ashboard.scheduler import collector_op


def sample(name: str, **labels: str) -> float:
    value = metrics.registry.get_sample_value("ashboard_" + name, labels)
    assert value is not None, (name, labels)
    return value


class MetricsTests(IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.object(metrics, "enabled", True))
        self.app = create_app()
        self.client = TestClient(self.app)

    def test_opt_in_and_idle_scrapes(self):
        with patch.object(metrics, "enabled", False):
            self.assertEqual(TestClient(create_app()).get("/metrics").status_code, 404)
        self.assertNotIn("/metrics", self.app.openapi()["paths"])
        scrape = self.client.get("/metrics")
        self.assertEqual(scrape.status_code, 200)
        self.assertFalse(scrape.history)
        self.assertIn("text/plain", scrape.headers["content-type"])
        self.assertIn('ashboard_sse_connections{route="/api/events"}', scrape.text)
        self.assertIn(
            'ashboard_http_requests_total{route="/api/meta",status="5xx"}', scrape.text
        )
        self.assertNotIn("process_cpu_seconds", scrape.text)
        self.assertEqual(self.client.get("/metrics").text, scrape.text)

    def test_log_levels_count_once_across_app_instances(self):
        create_app()
        before = sample("log_records_total", level="WARNING")
        logging.getLogger("ashboard.sources.unusual").warning("private-message")
        self.assertEqual(sample("log_records_total", level="WARNING"), before + 1)
        self.assertNotIn("private-message", self.client.get("/metrics").text)

    def test_log_categories_do_not_export_arguments(self):
        labels = dict(level="WARNING", component="quotes", reason="invalid_price")
        before = sample("log_reasons_total", **labels)
        logging.getLogger("ashboard.instruments").warning(
            "Invalid quote for %s: %s=%s", "private-symbol", "price", 0
        )
        self.assertEqual(sample("log_reasons_total", **labels), before + 1)
        self.assertNotIn("private-symbol", self.client.get("/metrics").text)

    def test_cache_gauges_follow_idle_cleanup_without_reloading(self):
        pool = shared.source.queries.series
        pool.clear()
        self.addCleanup(pool.clear)
        entry = pool.get("sh600001")
        entry._day = date(2026, 12, 11)
        entry._points = [MinutePricePoint(time="09:30", price=3, high=3, low=3)]
        before = sample("idle_cleanup_total")
        for metric in ("cache_entries", "cache_points"):
            self.assertEqual(sample(metric, cache="stock_minutes"), 1)
            self.assertEqual(sample(metric, cache="stock_candles"), 0)
        shared.clear_idle_caches()
        self.assertEqual(sample("idle_cleanup_total"), before + 1)
        self.assertEqual(sample("cache_points", cache="stock_minutes"), 0)
        self.assertEqual(sample("cache_entries", cache="stock_minutes"), 0)

    async def test_operations_follow_workers_and_restore_the_outer_context(self):
        def read():
            with metrics.upstream("tdx"):
                pass

        def calls(op: str):
            return sample(
                "upstream_requests_total", source="tdx", op=op, result="success"
            )

        outer, inner = calls("anomalies"), calls("stock_quotes")
        with metrics.upstream_op(collector_op("anomalies")):
            with metrics.upstream_op("stock_quotes"):
                await asyncio.to_thread(read)
            await asyncio.to_thread(read)
        self.assertEqual(calls("anomalies"), outer + 1)
        self.assertEqual(calls("stock_quotes"), inner + 1)

    def test_only_real_source_operation_pairs_are_seeded(self):
        self.assertEqual(
            {collector_op(symbol) for symbol in APAC_SYMBOLS}, {"overseas"}
        )
        self.assertEqual(collector_op("index charts"), "index_charts")
        for source, op in (
            ("mac", "index_charts"),
            ("minimax", "speech"),
            ("eastmoney", "overseas"),
        ):
            sample("upstream_requests_total", source=source, op=op, result="error")
            sample("upstream_request_duration_seconds_count", source=source, op=op)
        self.assertIsNone(
            metrics.registry.get_sample_value(
                "ashboard_upstream_request_duration_seconds_count",
                {"source": "mac", "op": "speech"},
            )
        )

    def test_invalid_symbols_and_unknown_paths_have_bounded_labels(self):
        route = "/api/price-profile/{symbol}"

        def failures(path: str):
            return sample("http_requests_total", route=path, status="4xx")

        invalid, unknown = failures(route), failures("unmatched")
        for path in (
            "/api/price-profile/private-symbol?base=private-token",
            "/api/private-path",
        ):
            self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(failures(route), invalid + 1)
        self.assertEqual(failures("unmatched"), unknown + 1)
        self.assertNotIn("private-", self.client.get("/metrics").text)

    def test_gzip_counts_encoded_response_and_failure_records_latency(self):
        @self.app.get("/api/encoded")
        def encoded():
            row = PriceDay(
                date=date(2026, 12, 25),
                close=4.2,
                state="ready",
                cells={420: {1: [1] * 1024}},
            )
            return profile_response([row], "", "gzip")

        @self.app.get("/api/fail")
        def fail():
            raise RuntimeError("offline")

        response = self.client.get("/api/encoded")
        size = int(response.headers["content-length"])
        self.assertLess(size, len(response.content))
        self.assertEqual(
            sample("http_response_bytes_total", route="/api/encoded"), size
        )
        with self.assertRaisesRegex(RuntimeError, "offline"):
            self.client.get("/api/fail")
        self.assertEqual(
            sample("http_requests_total", route="/api/fail", status="5xx"), 1
        )
        self.assertEqual(
            sample("http_request_duration_seconds_count", route="/api/fail"), 1
        )

    async def test_sse_disconnect_releases_gauge_and_skips_http_duration(self):
        route = "/api/stream"
        router = APIRouter()
        disconnect = asyncio.Event()

        @router.get(route, response_class=EventSourceResponse)
        async def stream():
            yield ServerSentEvent(comment="ping")
            yield ServerSentEvent(data=42)
            await asyncio.Event().wait()

        app = FastAPI()
        app.include_router(router)
        metrics.install(app, (router,))

        async def receive():
            await disconnect.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            if message.get("body", b"").startswith(b"data:"):
                self.assertEqual(sample("sse_connections", route=route), 1)
                disconnect.set()

        scope = {
            "type": "http",
            "method": "GET",
            "path": route,
            "headers": [],
            "query_string": b"",
        }
        await asyncio.wait_for(app(scope, receive, send), 2)
        self.assertEqual(sample("sse_connections", route=route), 0)
        self.assertEqual(sample("sse_events_total", route=route), 1)
        self.assertEqual(sample("http_request_duration_seconds_count", route=route), 0)
