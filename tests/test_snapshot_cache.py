import asyncio
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from threading import Event
from unittest.mock import patch
from zoneinfo import ZoneInfo

from ashboard.cache import SnapshotCache
from ashboard.history import DaySeriesLog
from ashboard.models import (
    Anomalies,
    Anomaly,
    BreadthCounts,
    BreadthPoint,
    Feed,
    IndexPricePoint,
    IndexPriceSeries,
    IndexRead,
    MarketState,
    MinutePricePoint,
    Observation,
    PricePoint,
    PriceSeries,
    Quote,
    Rank,
    Rankings,
    SecurityQuote,
    UpDownCount,
)
from ashboard.scheduler import Collector
from ashboard.service import MarketService

SHANGHAI = ZoneInfo("Asia/Shanghai")


class EmptySource:
    def collectors(self):
        return {}

    def release_client(self, name):
        pass


class SnapshotCacheTests(unittest.IsolatedAsyncioTestCase):
    async def test_coalesced_stock_quotes_preserve_newer_price_and_ranking_turnover(
        self,
    ):
        service = MarketService(EmptySource(), "test")
        now = datetime.now(SHANGHAI)
        symbol = "sh600000"
        event = Anomaly(
            id="a",
            symbol=symbol,
            name="测试",
            time="10:00:00",
            kind="stock",
            direction="up",
            label="急速拉升",
        )
        quote = SecurityQuote(
            kind="stock",
            symbol=symbol,
            name="测试",
            feed=Feed(as_of=now),
            price=12,
        )
        await service._publish(
            Observation(
                trade_date=now.date(),
                anomalies=Anomalies(
                    items=[event, event.model_copy(update={"id": "b"})]
                ),
                stocks={symbol: quote},
            )
        )
        older = quote.model_copy(
            update={
                "price": 11,
                "turnover_pct": 4.2,
                "feed": Feed(as_of=now - timedelta(seconds=1)),
            }
        )
        rank = Rank(symbol=symbol, name="测试", speed_pct=1)
        await service._publish(
            Observation(rankings=Rankings(rising=[rank]), stocks={symbol: older})
        )
        revision, update = await service.after(0)
        self.assertEqual(list(update.get("stocks", {})), [symbol])
        entry = update.get("stocks", {})[symbol]
        assert entry
        self.assertEqual(entry.price, 12)
        self.assertEqual(entry.turnover_pct, 4.2)
        self.assertEqual(update.get("stocks"), service.snapshot.stocks)
        data = service.snapshot.model_dump()
        self.assertNotIn("quote", data["anomalies"]["items"][0])
        self.assertNotIn("price", data["rankings"]["rising"][0])
        await service._publish(Observation(anomalies=Anomalies()))
        self.assertEqual((await service.after(revision))[1].get("stocks"), None)
        self.assertIn(symbol, service.snapshot.stocks)
        await service._publish(Observation(trade_date=(now.date() + timedelta(days=1))))
        self.assertEqual(service.snapshot.stocks, {})
        await service.close()

    async def test_rankings_keep_full_sides_on_restart_until_replaced_or_next_day(self):
        day = datetime.now(SHANGHAI).date()
        rows = [
            Rank(
                symbol=f"sh{i:06}",
                name=str(i),
                speed_pct=5 - i,
            )
            for i in range(10)
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            first = MarketService(
                EmptySource(),
                "test",
                cache_dir=path,
                archive=DaySeriesLog(path / "series"),
            )
            await first._publish(
                Observation(
                    trade_date=day,
                    rankings=Rankings(
                        rising=rows[:5],
                        falling=rows[5:],
                        rising_state="ready",
                        falling_state="ready",
                    ),
                )
            )
            await first.close()
            service = MarketService(
                EmptySource(),
                "test",
                cache_dir=path,
                archive=DaySeriesLog(path / "series"),
            )
            await service._publish(Observation(rankings=Rankings()))
            self.assertEqual(service.snapshot.rankings.rising, rows[:5])
            self.assertEqual(service.snapshot.rankings.falling, rows[5:])

            revision = service.revision
            fresh = list(reversed(rows[5:]))
            await service._publish(
                Observation(
                    rankings=Rankings(
                        rising=rows[:2], falling=fresh, feed=Feed(state="live")
                    )
                )
            )
            _, delta = await service.after(revision)
            self.assertEqual(delta.get("rankings"), service.snapshot.rankings)
            self.assertEqual(service.snapshot.rankings.rising, rows[:5])
            self.assertEqual(service.snapshot.rankings.rising_state, "ready")
            self.assertEqual(service.snapshot.rankings.falling, fresh)
            self.assertEqual(service.snapshot.rankings.feed.state, "partial")

            await service._publish(
                Observation(
                    trade_date=(day + timedelta(days=1)),
                    rankings=Rankings(rising=rows[:2]),
                )
            )
            self.assertEqual(service.snapshot.rankings.rising, rows[:2])
            self.assertEqual(service.snapshot.rankings.falling, [])
            await service.close()

    async def test_slow_disk_does_not_block_publication_or_lose_later_updates(self):
        day = datetime.now(SHANGHAI).date()
        writing, release = Event(), Event()
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            service = MarketService(EmptySource(), "test", cache_dir=cache)
            store = SnapshotCache.store

            def slow_store(target: SnapshotCache, snapshot: MarketState):
                writing.set()
                release.wait(3)
                store(target, snapshot)

            with patch.object(SnapshotCache, "store", slow_store):
                first = asyncio.create_task(
                    service._publish(Observation(trade_date=day))
                )
                try:
                    self.assertTrue(await asyncio.to_thread(writing.wait, 1))
                    await asyncio.wait_for(
                        service._publish(Observation(phase="open")), 1
                    )
                    self.assertEqual(service.snapshot.phase, "open")
                finally:
                    release.set()
                    await first
            await service.close()
            saved = SnapshotCache(cache).read_day("test", day)
            assert saved is not None
            self.assertEqual(saved.phase, "open")

    async def test_restart_restores_history_as_delayed_and_rolls_to_new_day(self):
        today = datetime.now(SHANGHAI).date()
        observed = datetime.combine(today, datetime.min.time(), SHANGHAI).replace(
            hour=10, minute=15
        )
        with (
            tempfile.TemporaryDirectory() as directory,
            patch("ashboard.service.monotonic", return_value=10.0),
        ):
            path = Path(directory)
            first = MarketService(
                EmptySource(),
                "test",
                cache_dir=path,
                archive=DaySeriesLog(path / "series"),
            )
            await first._publish(
                Observation(
                    trade_date=today,
                    charts=[
                        IndexRead(
                            quote=Quote(symbol="sh000001", name="上证"),
                            points=[
                                IndexPricePoint(
                                    time="10:15", price=3000, high=3000, low=3000
                                )
                            ],
                            chart_state="ready",
                            chart_feed=Feed(state="live", as_of=observed),
                        )
                    ],
                    breadth=BreadthCounts(
                        movers=UpDownCount(up=3000, down=2000),
                        feed=Feed(state="live", as_of=observed),
                    ),
                    breadth_points=[
                        BreadthPoint(
                            time="10:15", movers=UpDownCount(up=3000, down=2000)
                        )
                    ],
                )
            )
            # A pre-upgrade snapshot and journal included viewers' on-demand lines.
            old = first.snapshot.model_copy(deep=True)
            for key in ("sh600000", "sh510300"):
                old.charts[key] = old.charts["sh000001"]
            SnapshotCache(path).store(old)
            first.archive.append(
                [
                    PriceSeries(
                        symbol="sh600000",
                        trade_date=today,
                        points=[
                            MinutePricePoint(time="10:15", price=12, high=12, low=12)
                        ],
                    )
                ]
            )
            restored = MarketService(
                EmptySource(),
                "test",
                cache_dir=path,
                archive=DaySeriesLog(path / "series"),
            )
            self.assertEqual(restored.snapshot.trade_date, today)
            self.assertEqual(restored.snapshot.charts.keys(), {"sh000001", "breadth"})
            self.assertEqual(restored.series.rows.keys(), {"sh000001", "breadth"})
            self.assertIn("sh600000", restored.archive.read(today))
            line = restored.series.rows["sh000001"]
            assert isinstance(line, IndexPriceSeries)
            self.assertEqual(line.points[0].price, 3000)
            chart_feed = restored.snapshot.charts["sh000001"].feed
            assert chart_feed is not None
            self.assertEqual(chart_feed.state, "delayed")
            self.assertEqual(chart_feed.as_of, observed)
            assert restored.snapshot.breadth.movers is not None
            self.assertEqual(restored.snapshot.breadth.movers.up, 3000)
            self.assertEqual(restored.snapshot.breadth.feed.state, "delayed")
            self.assertEqual(
                restored.snapshot.generated_at, first.snapshot.generated_at
            )

            await restored._publish(Observation(trade_date=(today + timedelta(days=1))))
            self.assertNotIn("sh000001", restored.series.rows)
            self.assertEqual(restored.series.breadth, [])
            self.assertIsNone(restored.snapshot.breadth.movers)
            self.assertEqual(len(list(path.glob("state-????-??-??.json"))), 1)

    async def test_close_flushes_updates_inside_throttle_window(self):
        today = datetime.now(SHANGHAI).date()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            service = MarketService(
                EmptySource(),
                "test",
                cache_dir=path,
                archive=DaySeriesLog(path / "series"),
            )
            await service._publish(Observation(trade_date=today))
            await service._publish(
                Observation(breadth=BreadthCounts(movers=UpDownCount(up=10, down=5)))
            )
            await service.close()
            restored = MarketService(
                EmptySource(),
                "test",
                cache_dir=path,
                archive=DaySeriesLog(path / "series"),
            )
            assert restored.snapshot.breadth.movers is not None
            self.assertEqual(restored.snapshot.breadth.movers.up, 10)

    async def test_close_flushes_before_slow_collector_finishes(self):
        today = datetime.now(SHANGHAI).date()
        started, release = Event(), Event()

        class BlockingSource(EmptySource):
            def collectors(self):
                def read():
                    started.set()
                    release.wait(3)
                    return None

                return {"slow": Collector(5, read)}

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            service = MarketService(
                BlockingSource(),
                "test",
                cache_dir=path,
                archive=DaySeriesLog(path / "series"),
            )
            with service.scheduler.subscribe():
                self.assertTrue(await asyncio.to_thread(started.wait, 1))
                await service._publish(Observation(trade_date=today))
                await service._publish(
                    Observation(
                        breadth=BreadthCounts(movers=UpDownCount(up=20, down=10))
                    )
                )
            stored = Event()
            store = SnapshotCache.store

            def notify_store(cache, snapshot):
                store(cache, snapshot)
                stored.set()

            self.enterContext(patch.object(SnapshotCache, "store", notify_store))
            closing = asyncio.create_task(service.close())
            try:
                self.assertTrue(await asyncio.to_thread(stored.wait, 1))
                saved = SnapshotCache(path).read_day("test", today)
                assert saved is not None
                assert saved.breadth.movers is not None
                self.assertEqual(saved.breadth.movers.up, 20)
                self.assertFalse(closing.done())
            finally:
                release.set()
                await closing

    async def test_hong_kong_failure_keeps_last_quote(self):
        service = MarketService(EmptySource(), "test")
        chart = IndexRead(
            quote=Quote(symbol="HZ5017", name="恒生科技", price=6000),
            chart_state="ready",
            points=[PricePoint(time="10:15", price=6000)],
        )
        await service._publish(Observation(charts=[chart]))
        await service._publish(
            Observation(
                charts=[
                    IndexRead(
                        quote=Quote(
                            symbol="HZ5017",
                            name="恒生科技",
                            feed=Feed(state="unavailable"),
                        ),
                        chart_state="failed",
                    )
                ]
            )
        )
        self.assertEqual(
            service.snapshot.quotes[chart.quote.symbol].price, chart.quote.price
        )
        self.assertEqual(service.revision, 1)

    def test_cache_miss_is_quiet_but_invalid_files_name_the_source_and_day(self):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        day = datetime.now(SHANGHAI).date()
        snapshots = SnapshotCache(directory)
        with self.assertNoLogs("ashboard.cache", "WARNING"):
            self.assertIsNone(snapshots.read_day("eltdx", day))
        (directory / f"state-{day}.json").write_bytes(b"{")
        with self.assertLogs("ashboard.cache", "WARNING") as logs:
            self.assertIsNone(snapshots.read_day("eltdx", day))
        self.assertIn("eltdx", logs.output[0])
        self.assertIn(str(day), logs.output[0])

    def test_expiry_and_two_date_retention(self):
        today = datetime.now(SHANGHAI).date()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            cache = SnapshotCache(path)
            for days_ago in (0, 1, 2, 8):
                trade_date = today - timedelta(days=days_ago)
                snapshot = MarketState(
                    source="test",
                    generated_at=datetime.now(SHANGHAI),
                    trade_date=trade_date,
                )
                (path / f"state-{trade_date}.json").write_text(
                    snapshot.model_dump_json(), encoding="utf-8"
                )
            unrelated = path / "unrelated.json"
            unrelated.write_text("{}")
            loaded = cache.load("test")
            assert loaded is not None
            self.assertEqual(loaded.trade_date, today)
            cache.store(
                MarketState(
                    source="test",
                    generated_at=datetime.now(SHANGHAI),
                    trade_date=today,
                )
            )
            self.assertEqual(len(list(path.glob("state-*.json"))), 2)
            self.assertTrue(unrelated.exists())

    async def test_weekend_preserves_late_collectors_and_waits_for_session_confirmation(
        self,
    ):
        previous = datetime.now(SHANGHAI).date() - timedelta(days=1)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            service = MarketService(
                EmptySource(),
                "test",
                cache_dir=path,
                archive=DaySeriesLog(path / "series"),
            )
            await service._publish(Observation(trade_date=previous))
            await service._publish(
                Observation(breadth=BreadthCounts(movers=UpDownCount(up=123, down=0)))
            )
            await service.close()
            restored = MarketService(
                EmptySource(),
                "test",
                cache_dir=path,
                archive=DaySeriesLog(path / "series"),
            )
            assert restored.snapshot.breadth.movers is not None
            self.assertEqual(restored.snapshot.breadth.movers.up, 123)
            await restored._publish(
                Observation(breadth=BreadthCounts(movers=UpDownCount(up=456, down=0)))
            )
            await restored.close()
            loaded = SnapshotCache(path).load("test")
            assert loaded is not None
            assert loaded.breadth.movers is not None
            self.assertEqual(loaded.breadth.movers.up, 123)


if __name__ == "__main__":
    unittest.main()
