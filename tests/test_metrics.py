import asyncio
import logging
from dataclasses import replace
from datetime import date, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from eltdx.exceptions import PoolBusyError, ResponseTimeoutError
from eltdx.transport.actor import ActorSnapshot, RuntimeState, TcpState
from eltdx.transport.pool import BrokerSnapshot, PooledSocketTransport
from fastapi import APIRouter, FastAPI
from fastapi.sse import EventSourceResponse, ServerSentEvent
from fastapi.testclient import TestClient
from pydantic_core import to_json

from ashboard import metrics
from ashboard.api import shared, speech
from ashboard.api.profile_response import profile_response
from ashboard.app import create_app
from ashboard.cache_utils import LruCache, SingleFlightCache
from ashboard.calendar import SHANGHAI
from ashboard.instruments import APAC_SYMBOLS
from ashboard.models import PriceDay
from ashboard.scheduler import collector_op
from ashboard.sources.clients import ClientPool, MacClient, MarketPools
from ashboard.sources.quotes import read_index_ticks
from ashboard.sources.unusual import EventWindow
from tests.metric_samples import expect_metric


def sample(name: str, **labels: str) -> float:
    value = metrics.registry.get_sample_value("ashboard_" + name, labels)
    assert value is not None, (name, labels)
    return value


class MetricsTests(IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.object(metrics, "enabled", True))
        self.app = create_app()
        self.client = TestClient(self.app)

    def test_shared_cache_gauges_track_resident_entries(self):
        for name in (
            "stock_catalog",
            "breadth_distribution",
            "turnover",
            "stock_quotes",
        ):
            with self.subTest(cache=name):
                cache = SingleFlightCache[str, int](name, 1)
                before = sample("cache_entries", cache=name)
                cache.get("key", lambda: 1)
                self.assertEqual(sample("cache_entries", cache=name), before + 1)
                cache.expire(float("inf"))
                self.assertEqual(sample("cache_entries", cache=name), before)

    def test_only_successful_metrics_scrapes_are_silent(self):
        logger = logging.getLogger("uvicorn.access")
        with self.assertLogs(logger, level="INFO") as output:
            for method, path, status in [
                ("GET", "/metrics", 200),
                ("GET", "/metrics?x=1", 200),
                ("GET", "/metrics", 500),
                ("GET", "/api/meta", 200),
                ("GET", "/metrics-extra", 200),
                ("POST", "/metrics", 405),
            ]:
                logger.info(
                    '%s - "%s %s HTTP/%s" %d', "local", method, path, "1.1", status
                )
        self.assertEqual(
            [r.args for r in output.records],
            [
                ("local", "GET", "/metrics", "1.1", 500),
                ("local", "GET", "/api/meta", "1.1", 200),
                ("local", "GET", "/metrics-extra", "1.1", 200),
                ("local", "POST", "/metrics", "1.1", 405),
            ],
        )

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
        self.assertGreater(sample("python_allocated_blocks"), 0)
        if Path("/proc/self/statm").is_file():
            self.assertGreater(sample("process_resident_memory_bytes"), 0)

        def stable_metrics(body: str) -> list[str]:
            live = (
                "ashboard_python_allocated_blocks ",
                "ashboard_process_resident_memory_bytes ",
            )
            return [line for line in body.splitlines() if not line.startswith(live)]

        self.assertEqual(
            stable_metrics(self.client.get("/metrics").text),
            stable_metrics(scrape.text),
        )

    def test_sampler_reads_capacity_from_each_pool(self):
        pools = MarketPools()
        pools.tdx = ClientPool.tdx(9)
        pools.mac = ClientPool(MacClient, limit=2)
        pools.sample_metrics()
        self.assertEqual(sample("pool_capacity", pool="tdx"), 9)
        self.assertEqual(sample("pool_capacity", pool="mac"), 2)
        with pools.tdx.borrow() as client:
            self.assertEqual(pools.tdx.occupancy().capacity, client.pool_size)
        self.assertEqual(pools.tdx.occupancy(), metrics.PoolUsage(9))

    def test_tdx_sampler_observes_transport_instead_of_borrowers(self):
        pools = MarketPools()
        self.assertEqual(pools.tdx.occupancy(), metrics.PoolUsage(6))
        with pools.tdx.borrow() as client, pools.tdx.borrow() as other:
            self.assertIs(client, other)
            self.assertEqual(pools.tdx.occupancy(), metrics.PoolUsage(6))
            transport = client.transport
            assert isinstance(transport, PooledSocketTransport)
            snapshot = transport.diagnostics
            broker = BrokerSnapshot(
                pool_epoch=1,
                idle_slots=0,
                waiter_count=2,
                pin_waiter_count=1,
                active_leases=6,
                closed=False,
            )
            with patch.object(
                PooledSocketTransport, "diagnostics", replace(snapshot, broker=broker)
            ):
                self.assertEqual(pools.tdx.occupancy(), metrics.PoolUsage(6, 6, 3))
        self.assertEqual(pools.tdx.occupancy(), metrics.PoolUsage(6))

    def test_idle_owner_keeps_ready_slots_without_an_active_borrower(self):
        pools = MarketPools()
        self.addCleanup(pools.release)
        with pools.tdx.borrow("index charts") as client:
            transport = client.transport
            assert isinstance(transport, PooledSocketTransport)
            snapshot = transport.diagnostics
        ready = ActorSnapshot(
            1, RuntimeState.RUNNING, TcpState.READY, 1, None, True, 0, 0, 0, None
        )
        actors = (ready, replace(ready, tcp_state=TcpState.HANDSHAKING))
        with patch.object(
            PooledSocketTransport, "diagnostics", replace(snapshot, actors=actors)
        ):
            self.assertEqual(pools.tdx.occupancy(), metrics.PoolUsage(6, ready=1))
            expect_metric(self, "tdx_ready_slots_sum", 1)
            pools.sample_metrics()
            pools.release()
            self.assertEqual(pools.tdx.occupancy(), metrics.PoolUsage(6))

    def test_only_explicit_pool_rejections_count_as_busy(self):
        labels = dict(source="tdx", op="stock_minutes")
        before = sample("tdx_pool_busy_total", **labels)
        with metrics.upstream_op("stock_minutes"):
            for error in (PoolBusyError, ResponseTimeoutError):
                with self.assertRaises(error), metrics.upstream("tdx"):
                    raise error("private-host")
        self.assertEqual(sample("tdx_pool_busy_total", **labels), before + 1)

    def test_mac_routes_compare_the_same_live_index_or_market_only(self):
        sample("mac_node_connections_total", node="1", result="error")
        sample("mac_pool_wait_duration_seconds_count", op="index_charts")
        sample("mac_pool_borrows_total", op="anomalies", result="waited")
        sample("mac_node_requests_total", op="anomalies", node="3", result="error")
        self.enterContext(patch.dict(metrics._last_node, clear=True))
        first, second = (
            MacClient(host="private-first"),
            MacClient(host="private-second"),
        )
        day = date(2026, 12, 11)
        for op in ("index_charts", "anomalies"):
            sample("mac_node_transitions_total", op=op, result="changed")
        expect_metric(
            self, "mac_node_transitions_total", 1, op="index_charts", result="same"
        )
        expect_metric(
            self, "mac_node_transitions_total", 1, op="index_charts", result="changed"
        )
        expect_metric(
            self, "mac_node_transitions_total", 2, op="anomalies", result="changed"
        )
        with patch.object(
            MacClient,
            "get_tick_chart",
            side_effect=lambda market, code, **_: SimpleNamespace(
                market=market, code=code
            ),
        ):
            with metrics.upstream_op("index_charts"):
                read_index_ticks(first, "sh000001", day)
                read_index_ticks(second, "sz399001", day)
                with metrics.upstream_op("anomaly_history"):
                    read_index_ticks(second, "sh000001", day)
                read_index_ticks(first, "sh000001", day)
                read_index_ticks(second, "sh000001", day)
        now = datetime(2026, 12, 11, 10, tzinfo=SHANGHAI)
        window = EventWindow()
        with (
            metrics.upstream_op("anomalies"),
            patch("ashboard.sources.unusual.read_rows", return_value=[]),
        ):
            for client in (first, second):
                window.read(client, day, now, closed=False)
        self.assertNotIn("private-", self.client.get("/metrics").text)

    def test_pool_samples_distinguish_full_from_queued(self):
        metrics.sample_pool("tdx", metrics.PoolUsage(6))
        expected = {
            "in_use_count": 4,
            "in_use_sum": 15,
            "waiters_sum": 2,
            "full_samples_total": 2,
            "queued_samples_total": 1,
        }
        before = {key: sample("pool_" + key, pool="tdx") for key in expected}
        for usage in [(0, 0), (3, 0), (6, 0), (6, 2)]:
            metrics.sample_pool("tdx", metrics.PoolUsage(6, *usage))
        for key, delta in expected.items():
            self.assertEqual(sample("pool_" + key, pool="tdx"), before[key] + delta)
        self.assertIn(
            'ashboard_pool_capacity{pool="tdx"} 6.0', self.client.get("/metrics").text
        )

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

    async def test_cache_gauges_follow_idle_cleanup_without_reloading(self):
        pool = shared.source.queries.series
        pool.clear()
        self.addCleanup(pool.clear)
        entry = pool.get("sh600001")
        stamp = datetime(2026, 12, 11, 9, 32, tzinfo=SHANGHAI)
        bar = SimpleNamespace(time=stamp, high=3.2, low=2.9, close=3, amount=50)
        for stage in ("encode", "decode"):
            expect_metric(
                self, "series_work_duration_seconds_count", 1, stage=stage, kind="price"
            )
            expect_metric(
                self, "series_work_points_total", 1, stage=stage, kind="price"
            )
        with patch.object(
            entry, "_read_bars", return_value=SimpleNamespace(bars=[bar])
        ) as read:
            points = await entry.minutes(stamp.date())
            assert points
            self.assertEqual(await entry.minutes(stamp.date()), points)
            self.assertEqual(
                sample("cache_payload_bytes", cache="stock_minutes"),
                len(to_json(points)),
            )
            read.assert_called_once()
        self.enterContext(patch.object(speech, "cache", LruCache(speech.CACHE_SIZE)))
        with patch.dict("os.environ", {"MINIMAX_API_KEY": "test"}):
            voice = speech.configured_voice()
        assert voice
        speech.cache.put((voice, "测试"), b"audio")
        self.assertEqual(sample("cache_payload_bytes", cache="speech"), len(b"audio"))
        before = sample("idle_cleanup_total")
        for metric in ("cache_entries", "cache_points"):
            self.assertEqual(sample(metric, cache="stock_minutes"), 1)
            self.assertEqual(sample(metric, cache="stock_candles"), 0)
        shared.clear_idle_caches()
        self.assertEqual(sample("idle_cleanup_total"), before + 1)
        self.assertEqual(sample("cache_points", cache="stock_minutes"), 0)
        self.assertEqual(sample("cache_entries", cache="stock_minutes"), 0)
        for cache in ("stock_minutes", "speech"):
            self.assertEqual(sample("cache_payload_bytes", cache=cache), 0)
        for phase in ("before", "after"):
            self.assertGreater(sample("idle_python_allocated_blocks", phase=phase), 0)
            if Path("/proc/self/statm").is_file():
                self.assertGreater(sample("idle_resident_memory_bytes", phase=phase), 0)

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
