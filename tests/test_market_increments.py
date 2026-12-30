import unittest
from datetime import date, datetime
from unittest.mock import patch

from ashboard.api.events import events
from ashboard.incremental import patch_adapter
from ashboard.models import (
    Anomaly,
    BreadthCounts,
    BreadthPoint,
    IndexFunding,
    LimitWave,
    MarketState,
    Observation,
    Quote,
    UpDownCount,
)
from ashboard.scheduler import _CollectionSchedule
from ashboard.service import MarketService
from ashboard.sources.eltdx import EltdxSource


class IncrementTests(unittest.IsolatedAsyncioTestCase):
    async def test_symbol_only_patch_and_slow_subscriber(self):
        service = MarketService(EltdxSource(), "test")
        a = Quote(symbol="sh000001", name="上证指数", price=3000)
        b = a.model_copy(update={"symbol": "sz399001"})
        await service._publish(
            Observation(quotes=[a, b], trade_date=date(2026, 12, 14))
        )
        await service._publish(
            Observation(
                breadth=BreadthCounts(movers=UpDownCount(up=12, down=0)),
                phase="open",
                breadth_points=[
                    BreadthPoint(time="09:31", movers=UpDownCount(up=10, down=3))
                ],
            )
        )
        revised = a.model_copy(update={"price": 3001})
        await service._publish(Observation(quotes=[revised, b]))
        revision, latest = await service.after(2)
        self.assertEqual(set(latest), {"generated_at", "quotes"})
        self.assertEqual(latest.get("quotes"), {a.symbol: revised})
        _, slow = await service.after(0)
        self.assertEqual(slow.get("quotes"), {a.symbol: revised, b.symbol: b})
        breadth = slow.get("breadth")
        assert breadth is not None
        assert breadth.movers is not None
        self.assertEqual(breadth.movers.up, 12)
        chart = slow.get("charts", {})["breadth"]
        assert chart is not None
        self.assertEqual((chart.state, chart.trade_date), ("ready", date(2026, 12, 14)))
        self.assertNotIn(b'"points"', patch_adapter.dump_json(slow))
        self.assertEqual(slow.get("phase"), "open")
        await service._publish(Observation(quotes=[revised]))
        self.assertEqual(service.revision, revision)
        await service._publish(
            Observation(index_funding={a.symbol: IndexFunding(main_net=5)})
        )
        await service._publish(Observation(index_funding={}))
        self.assertEqual(
            service.engine.since(revision).get("index_funding"), {a.symbol: None}
        )

    async def test_rollover_discards_pending_alerts_but_keeps_delivered_batches(self):
        service = MarketService(EltdxSource(), "test")
        today, tomorrow = date(2026, 12, 14), date(2026, 12, 15)
        alert = Anomaly(
            id="old",
            symbol="sh600000",
            name="浦发",
            kind="stock",
            direction="up",
            label="拉升",
            time="10:01:01",
        )
        fresh = alert.model_copy(update={"id": "new"})
        with service.subscribe() as fast, service.subscribe() as slow:
            await service._publish(Observation(trade_date=today, alerts=[alert]))
            _, delivered, _ = fast.drain()
            await service._publish(Observation(trade_date=tomorrow, alerts=[fresh]))
            await service._publish(Observation(trade_date=today, alerts=[alert]))
            self.assertEqual(delivered, [alert])
            for stream in (fast, slow):
                snapshot, pending, waves = stream.drain()
                assert isinstance(snapshot, MarketState)
                self.assertEqual(snapshot.trade_date, tomorrow)
                self.assertEqual(pending, [fresh])
                self.assertEqual(waves, [])
                self.assertEqual(stream.drain(), (None, [], []))

    async def test_wave_is_live_only_and_shared_by_all_subscribers(self):
        service = MarketService(EltdxSource(), "test")
        wave = LimitWave(
            label="翘板潮",
            count=10,
            at=datetime.fromisoformat("2026-12-14T10:00:00+08:00"),
        )
        with (
            patch("ashboard.api.events.market", service),
            patch("ashboard.api.events.session_changes", return_value={}),
        ):
            first, second = events(), events()
            for stream in (first, second):
                await anext(stream)
                self.assertEqual((await anext(stream)).event, "snapshot")
            await service._publish(Observation(waves=[wave]))
            with service.subscribe() as late:
                self.assertFalse(late.drain()[2])
            for stream in (first, second):
                message = await anext(stream)
                self.assertEqual((message.event, message.data), ("wave", wave))
                await stream.aclose()

    async def test_alerts_survive_slow_stream_but_never_enter_state(self):
        service = MarketService(EltdxSource(), "test")
        stream = events()
        with (
            patch("ashboard.api.events.market", service),
            patch("ashboard.api.events.session_changes", return_value={}),
        ):
            await anext(stream)
            await anext(stream)
            alert = Anomaly(
                id="one",
                symbol="sh600000",
                name="浦发",
                kind="stock",
                direction="up",
                label="拉升",
                time="10:01:01",
            )
            await service._publish(Observation(alerts=[alert], phase="open"))
            await service._publish(
                Observation(alerts=[alert.model_copy(update={"id": "two"})])
            )
            change = await anext(stream)
            self.assertEqual(change.event, "update")
            self.assertNotIn("浦发", change.raw_data or "")
            message = await anext(stream)
            self.assertEqual(message.event, "alerts")
            self.assertEqual([item.id for item in message.data], ["one", "two"])
            self.assertNotIn("浦发", service.snapshot.model_dump_json())
            await stream.aclose()
            self.assertFalse(service._streams)


class CollectionScheduleTests(unittest.TestCase):
    def test_closed_retries_reset_and_respect_session_boundaries(self):
        schedule = _CollectionSchedule("N225", 60)
        with patch("ashboard.scheduler.market_schedule", return_value=(False, 600)):
            self.assertEqual(
                [schedule.delay(1, 601, True) for _ in range(4)], [59, 59, 59, 600]
            )
            self.assertEqual(schedule.delay(1, 601, False), 600)
            self.assertEqual(schedule.delay(1, 601, True), 59)
            self.assertEqual(schedule.delay(2, 1, True), 0)
            self.assertEqual(_CollectionSchedule("KS11", 60).delay(1, 601, True), 600)
        with patch("ashboard.scheduler.market_schedule", return_value=(True, 3)):
            self.assertEqual(schedule.delay(1, 4, True), 3)
