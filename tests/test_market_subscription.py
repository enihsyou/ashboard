import asyncio
import json
import unittest
from contextlib import aclosing
from datetime import date, datetime
from threading import Event
from unittest.mock import patch

from ashboard import metrics
from ashboard.api import shared, speech
from ashboard.api.events import events
from ashboard.app import app
from ashboard.cache_utils import LruCache, SingleFlightCache
from ashboard.calendar import SHANGHAI
from ashboard.constants import IDLE_GRACE
from ashboard.models import BreadthCounts, Observation, Quote, UpDownCount
from ashboard.scheduler import Collector
from ashboard.service import MarketService
from ashboard.sources.clients import MarketPools


class SampleSource:
    def __init__(self):
        self.pools = MarketPools()
        self.loop = asyncio.get_running_loop()
        self.started = asyncio.Queue()
        self.released = asyncio.Queue()
        self.release = Event()
        self.release.set()

        self.collector = Collector(3600, self.read)

    def collectors(self) -> dict[str, Collector]:
        return {"index quotes": self.collector}

    def release_client(self, name):
        self.loop.call_soon_threadsafe(self.released.put_nowait, name)

    def close(self):
        pass

    def read(self):
        self.loop.call_soon_threadsafe(self.started.put_nowait, None)
        if not self.release.wait(3):
            raise TimeoutError("test did not release collector")
        return Observation(trade_date=date(2026, 12, 11))


class MarketSubscriptionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.source = SampleSource()
        self.market = MarketService(self.source, "test")
        self.enterContext(patch("ashboard.app.market", self.market))
        self.enterContext(patch("ashboard.api.events.market", self.market))
        self.enterContext(patch("ashboard.app.source", self.source))
        self.enterContext(
            patch("ashboard.scheduler.market_schedule", return_value=(True, 3600))
        )
        self.addAsyncCleanup(self.market.close)
        self.addCleanup(self.source.release.set)

    async def request(self, path, receive, send):
        await app(
            {
                "type": "http",
                "asgi": {"version": "3.0", "spec_version": "2.3"},
                "http_version": "1.1",
                "method": "GET",
                "scheme": "http",
                "path": path,
                "query_string": b"",
                "headers": [],
            },
            receive,
            send,
        )

    async def connect(self, *, block_send=False):
        disconnected = asyncio.Event()
        first = asyncio.Future()

        async def receive():
            await disconnected.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            if message["type"] == "http.response.body" and not first.done():
                if message["body"].startswith((b"event: clock", b"event: calendar")):
                    return
                first.set_result(message["body"])
                if block_send:
                    await asyncio.Future()

        task = asyncio.create_task(self.request("/api/events", receive, send))

        async def disconnect():
            disconnected.set()
            await asyncio.wait_for(task, 1)

        self.addAsyncCleanup(disconnect)
        return await asyncio.wait_for(first, 1), disconnect

    async def test_fast_viewers_only_receive_changes_while_slow_viewer_catches_up(self):
        self.enterContext(patch("ashboard.api.events.session_changes", return_value={}))
        streams = [await self.enterAsyncContext(aclosing(events())) for _ in range(3)]
        for stream in streams:
            self.assertEqual((await anext(stream)).event, "clock")
            await anext(stream)
        first, second, slow = streams
        await self.market._publish(Observation(phase="open"))
        await anext(first)
        await anext(second)
        await self.market._publish(
            Observation(breadth=BreadthCounts(movers=UpDownCount(up=12, down=0)))
        )
        fast = await anext(first)
        self.assertEqual(fast.raw_data, (await anext(second)).raw_data)
        patch_data = json.loads(fast.raw_data or "")
        self.assertNotIn("phase", patch_data)
        self.assertEqual(patch_data["breadth"]["movers"]["up"], 12)
        catch_up = json.loads((await anext(slow)).raw_data or "")
        self.assertEqual(catch_up["phase"], "open")
        self.assertEqual(catch_up["breadth"]["movers"]["up"], 12)

    async def test_stream_replaces_snapshot_when_trading_date_changes(self):
        self.enterContext(patch("ashboard.api.events.session_changes", return_value={}))
        await self.market._publish(Observation(trade_date=date(2026, 12, 11)))
        stream = await self.enterAsyncContext(aclosing(events()))
        with patch("ashboard.api.events.time_ns", return_value=1797210840123000000):
            clock = await anext(stream)
        self.assertEqual(clock.event, "clock")
        self.assertEqual(clock.data, 1797210840123)
        self.assertEqual((await anext(stream)).event, "snapshot")
        await self.market._publish(Observation(phase="closed"))
        self.assertEqual((await anext(stream)).event, "update")
        await self.market._publish(Observation(trade_date=date(2026, 12, 14)))
        reset = await anext(stream)
        self.assertEqual(reset.event, "snapshot")
        self.assertEqual(reset.raw_data, self.market.snapshot.model_dump_json())

    async def test_calendar_event_reports_the_current_day_not_the_snapshot_day(self):
        today = date(2026, 12, 25)
        await self.market._publish(Observation(trade_date=date(2026, 12, 24)))
        midnight = datetime(2026, 12, 26, tzinfo=SHANGHAI)
        with patch("ashboard.api.events.time_ns") as clock:
            clock.return_value = int(midnight.timestamp()) * 1_000_000_000 - 1
            stream = await self.enterAsyncContext(aclosing(events()))
            self.assertEqual((await anext(stream)).event, "clock")
            clock.return_value += 1
            event = await anext(stream)
            self.assertEqual(event.event, "calendar")
            self.assertEqual(event.data["HK"].day, today)
            self.assertEqual(event.data["HK"].sessions, [])
            self.assertEqual((await anext(stream)).event, "snapshot")

    async def test_reconnect_cancels_idle_deadline_and_close_skips_grace(self):
        scheduler = self.market.scheduler
        _, disconnect = await self.connect()
        await asyncio.wait_for(self.source.started.get(), 1)
        worker = scheduler._worker
        stop = scheduler._stop
        await disconnect()
        idle = scheduler._idle
        assert idle is not None
        self.assertEqual(IDLE_GRACE, 300)
        self.assertAlmostEqual(
            idle.when() - asyncio.get_running_loop().time(), 300, delta=1
        )
        _, leave = await self.connect()
        self.assertTrue(idle.cancelled())
        self.assertIs(scheduler._worker, worker)
        self.assertIs(scheduler._stop, stop)
        self.assertFalse(stop.is_set())
        self.assertTrue(self.source.released.empty())
        await leave()
        second = scheduler._idle
        assert second is not None
        self.assertIsNot(second, idle)
        await asyncio.wait_for(scheduler.close(), 1)
        self.assertTrue(second.cancelled())
        self.assertTrue(stop.is_set())
        self.assertEqual(self.source.released.get_nowait(), "index quotes")

    async def test_idle_expiry_clears_rebuildable_data_and_keeps_fresh_values(self):
        pool = shared.source.queries.series
        entry = pool.get("sh600000")
        self.addCleanup(pool.clear)
        self.enterContext(patch.object(speech, "cache", LruCache(speech.CACHE_SIZE)))
        with patch.dict("os.environ", {"MINIMAX_API_KEY": "test"}):
            voice = speech.configured_voice()
        assert voice
        speech.cache.put((voice, "异动"), b"audio")
        cache = SingleFlightCache[str, int]("review", 2)
        cache.get("fresh", lambda: 1)
        cache.get("expired", lambda: 2, ttl=lambda _: 0)
        scheduler = MarketService(
            self.source, "test", on_idle=shared.clear_idle_caches
        ).scheduler
        self.addAsyncCleanup(scheduler.close)
        with patch("ashboard.scheduler.IDLE_GRACE", 0), scheduler.subscribe():
            await asyncio.wait_for(self.source.started.get(), 1)
            self.assertIs(pool.get("sh600000"), entry)
            self.assertTrue(speech.cache)
        self.assertEqual(
            await asyncio.wait_for(self.source.released.get(), 1), "index quotes"
        )
        self.assertIsNot(pool.get("sh600000"), entry)
        self.assertFalse(speech.cache)
        self.assertEqual(cache.get("fresh", lambda: 3), 1)
        self.assertEqual(
            cache.get_many(
                ["expired"],
                lambda missing: {"expired": missing["expired"] or 4},
                ttl=lambda _: 1,
            ),
            {"expired": 4},
        )

    async def test_startup_warms_snapshot_and_pauses_without_sse(self):
        self.enterContext(patch.object(metrics, "enabled", True))
        before = (
            metrics.registry.get_sample_value("ashboard_tdx_ready_slots_count") or 0
        )
        self.enterContext(patch("ashboard.scheduler.IDLE_GRACE", 0))
        messages = []

        async def receive():
            return {"type": "http.request"}

        async def send(message):
            messages.append(message)

        async with app.router.lifespan_context(app):
            await asyncio.wait_for(self.source.started.get(), 1)
            self.assertGreater(
                metrics.registry.get_sample_value("ashboard_tdx_ready_slots_count")
                or 0,
                before,
            )
            await asyncio.wait_for(self.market.after(0), 1)
            await asyncio.wait_for(self.market.scheduler._warmed.wait(), 1)
            assert self.market.scheduler._worker is not None
            await asyncio.wait_for(asyncio.shield(self.market.scheduler._worker), 1)
            await self.request("/api/snapshot", receive, send)
            self.assertEqual(messages[0]["status"], 404)
            self.assertEqual(self.market.snapshot.trade_date, date(2026, 12, 11))
            self.assertTrue(self.source.started.empty())

    async def test_delay_starts_with_second_collection(self):
        self.enterContext(patch.object(metrics, "enabled", True))
        self.source.collector = Collector(0.1, self.source.read)

        def samples():
            return (
                metrics.registry.get_sample_value(
                    "ashboard_collector_delay_seconds_count", {"op": "index_quotes"}
                )
                or 0
            )

        before = samples()
        with self.market.scheduler.subscribe():
            await asyncio.wait_for(self.source.started.get(), 1)
            self.assertEqual(samples(), before)
            await asyncio.wait_for(self.source.started.get(), 1)
            self.assertGreater(samples(), before)

    async def test_clients_share_collection_and_last_disconnect_pauses_it(self):
        first, disconnect_first = await self.connect()
        self.assertTrue(first.startswith(b"event: snapshot"))
        await asyncio.wait_for(self.source.started.get(), 1)
        await asyncio.wait_for(self.market.after(0), 1)
        worker = self.market.scheduler._worker
        assert worker is not None

        second, disconnect_second = await self.connect(block_send=True)
        self.assertIn(b"2026-12-11", second)
        await disconnect_first()
        self.assertFalse(worker.done())
        self.assertIs(self.market.scheduler._worker, worker)
        self.assertTrue(self.source.started.empty())

        with patch("ashboard.scheduler.IDLE_GRACE", 0):
            await disconnect_second()
        await asyncio.wait_for(asyncio.shield(worker), 1)
        self.assertTrue(self.source.started.empty())

        self.assertEqual(self.source.released.get_nowait(), "index quotes")
        snapshot, disconnect = await self.connect()
        self.assertIn(b"2026-12-11", snapshot)
        await asyncio.wait_for(self.source.started.get(), 1)
        self.assertEqual(self.market.revision, 1)
        await disconnect()

    async def test_reconnect_reuses_closed_snapshot_until_next_session(self):
        with patch("ashboard.scheduler.market_schedule", return_value=(False, 7200)):
            await self.market.warmup()
            await self.market.close()
        await asyncio.wait_for(self.source.started.get(), 1)
        waiting, reopen = asyncio.Event(), asyncio.Event()

        async def wait_for_open(stop, delay):
            self.assertAlmostEqual(delay, 7200, delta=2)
            waiting.set()
            await reopen.wait()

        self.addCleanup(reopen.set)
        with patch("ashboard.scheduler._wait_for_stop", wait_for_open):
            snapshot, disconnect = await self.connect()
            self.assertIn(b"2026-12-11", snapshot)
            await asyncio.wait_for(waiting.wait(), 1)
            self.assertTrue(self.source.started.empty())
        reopen.set()
        await asyncio.wait_for(self.source.started.get(), 1)
        await disconnect()

    async def test_market_break_releases_client_while_still_subscribed(self):
        with patch("ashboard.scheduler.market_schedule", return_value=(False, 7200)):
            with self.market.scheduler.subscribe():
                name = await asyncio.wait_for(self.source.released.get(), 1)
                self.assertEqual(name, "index quotes")
                assert self.market.scheduler._worker is not None
                self.assertFalse(self.market.scheduler._worker.done())

    async def test_market_open_stream_publishes_index_quote_and_stops_on_disconnect(
        self,
    ):
        quote = Quote(symbol="sh000001", name="上证指数", price=3100)
        closed = asyncio.Event()

        async def updates(stop, _deadline):
            try:
                yield Observation(quotes=[quote])
                await stop.wait()
            finally:
                closed.set()

        self.source.collector = Collector(3600, self.source.read, stream=updates)
        market = MarketService(self.source, "test")
        self.addAsyncCleanup(market.close)
        with (
            patch("ashboard.api.events.market", market),
            patch("ashboard.scheduler.datetime", wraps=datetime) as clock,
        ):
            clock.now.return_value = datetime(2026, 12, 14, 10, tzinfo=SHANGHAI)
            _, disconnect = await self.connect()
            _, update = await asyncio.wait_for(market.after(0), 1)
            self.assertEqual(update.get("quotes"), {quote.symbol: quote})
            self.assertTrue(self.source.started.empty())
            with patch("ashboard.scheduler.IDLE_GRACE", 0):
                await disconnect()
            await asyncio.wait_for(closed.wait(), 1)

    async def test_client_connecting_during_warmup_shares_collector(self):
        self.source.release.clear()
        async with app.router.lifespan_context(app):
            await asyncio.wait_for(self.source.started.get(), 1)
            worker = self.market.scheduler._worker
            assert worker is not None
            _, disconnect = await self.connect()
            self.assertIs(self.market.scheduler._worker, worker)
            self.source.release.set()
            await asyncio.wait_for(self.market.scheduler._warmed.wait(), 1)
            await asyncio.wait_for(self.market.after(0), 1)
            self.assertFalse(worker.done())
            self.assertTrue(self.source.started.empty())
            await disconnect()

    async def test_reconnect_waits_for_dispatched_read(self):
        self.source.release.clear()
        _, disconnect = await self.connect()
        await asyncio.wait_for(self.source.started.get(), 1)
        worker = self.market.scheduler._worker
        with patch("ashboard.scheduler.IDLE_GRACE", 0):
            await disconnect()
            await asyncio.wait_for(self.market.scheduler._stop.wait(), 1)

        _, disconnect_again = await self.connect()
        self.assertIs(self.market.scheduler._worker, worker)
        self.assertTrue(self.source.started.empty())
        self.source.release.set()
        await asyncio.wait_for(self.source.started.get(), 1)
        self.assertEqual(self.market.revision, 1)
        await disconnect_again()
