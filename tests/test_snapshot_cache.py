import asyncio
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from threading import Event
from unittest.mock import patch
from zoneinfo import ZoneInfo

from ashboard.api.shared import _restore_funding
from ashboard.cache import CachedMarket, SnapshotCache
from ashboard.calendar import previous_trading_day
from ashboard.models import (
    Anomalies,
    Anomaly,
    BreadthCounts,
    BreadthPoint,
    ChartMeta,
    Feed,
    FlowPoint,
    Funding,
    FundingSeries,
    FundingState,
    IndexOrders,
    IndexPricePoint,
    IndexPriceSeries,
    IndexRead,
    MarketState,
    Observation,
    PricePoint,
    Quote,
    Rank,
    Rankings,
    SecurityQuote,
    UpDownCount,
)
from ashboard.scheduler import Collector
from ashboard.service import MarketService
from ashboard.sources.eltdx import EltdxSource
from tests.market_fixtures import market_flow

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

            def slow_store(target: SnapshotCache, snapshot: CachedMarket):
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
            saved = CachedMarket.model_validate_json(
                (cache / "market.json").read_bytes()
            ).state
            assert saved is not None
            self.assertEqual(saved.phase, "open")

    async def test_restart_restores_public_series_as_delayed_and_rolls_to_new_day(self):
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
            restored = MarketService(
                EmptySource(),
                "test",
                cache_dir=path,
            )
            self.assertEqual(restored.snapshot.trade_date, today)
            self.assertEqual(restored.snapshot.charts.keys(), {"sh000001", "breadth"})
            self.assertEqual(restored.series.rows.keys(), {"sh000001", "breadth"})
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
            self.assertEqual(len(list(path.glob("*.json"))), 1)

    async def test_restart_keeps_index_orders_when_market_flow_is_revised(self):
        path = Path(self.enterContext(tempfile.TemporaryDirectory()))
        now = datetime.now(SHANGHAI).replace(hour=9, minute=31)
        feed = Feed(state="live", as_of=now)
        orders = IndexOrders(amount=100, inflow=35, outflow=5, sampled_at=34254)
        point = FlowPoint(
            time="09:31", market=market_flow(10), index_orders={"sh000001": orders}
        )
        first = MarketService(EmptySource(), "eltdx", cache_dir=path)
        funding = Funding(
            state=FundingState(feed=feed, current=point.market), points=[point]
        )
        await first._publish(Observation(trade_date=now.date(), funding=funding))
        await first.close()

        source = EltdxSource()
        restored = MarketService(source, "eltdx", cache_dir=path)
        _restore_funding(restored, source)
        self.assertEqual(restored.snapshot.funding.current, point.market)
        self.assertEqual(restored.snapshot.funding.feed.state, "delayed")
        self.assertEqual(source.session.last_funding.points, [point])

        source.session.history.dates = now.date(), None
        source.session.history.loaded.set()
        revised = FlowPoint(time=point.time, market=market_flow(15))
        refresh = Funding(
            state=FundingState(feed=feed, current=revised.market), points=[revised]
        )
        with patch("ashboard.sources.eltdx.read_dashboard_flow", return_value=refresh):
            update = source.collectors()["funding"].read()
        assert update is not None
        await restored._publish(update)
        self.assertEqual(restored.snapshot.funding.current, revised.market)
        line = restored.series.rows["funding"]
        assert isinstance(line, FundingSeries)
        self.assertEqual(
            line.points,
            [revised.model_copy(update={"index_orders": point.index_orders})],
        )

    def test_load_discards_orphaned_and_wrong_day_series(self):
        cache = SnapshotCache(Path(self.enterContext(tempfile.TemporaryDirectory())))
        now = datetime.now(SHANGHAI)
        day = now.date()
        meta = ChartMeta(state="ready", feed=Feed(), rev=1, trade_date=day)
        state = MarketState(
            source="test", generated_at=now, trade_date=day, charts={"funding": meta}
        )
        line = FundingSeries(trade_date=day - timedelta(days=1), points=[])
        cache.store(
            CachedMarket(
                state=state,
                series={
                    "funding": line,
                    "orphan": line.model_copy(update={"trade_date": day}),
                },
            )
        )

        restored = cache.load("test")
        assert restored is not None
        self.assertEqual(restored.series, {})
        self.assertEqual(restored.state.charts["funding"].state, "loading")

    async def test_restart_uses_each_markets_own_session_for_public_charts(self):
        path = Path(self.enterContext(tempfile.TemporaryDirectory()))
        now = datetime.now(SHANGHAI)
        day = previous_trading_day(now.date())
        service = MarketService(EmptySource(), "test", cache_dir=path)
        await service._publish(
            Observation(
                trade_date=day,
                charts=[
                    IndexRead(
                        quote=Quote(symbol="HZ5017", name="恒生科技", price=6000),
                        chart_feed=Feed(state="live", as_of=now),
                        chart_state="ready",
                        points=[PricePoint(time="10:15", price=6000)],
                    )
                ],
            )
        )
        restored = MarketService(EmptySource(), "test", cache_dir=path)
        self.assertEqual(restored.snapshot.trade_date, day)
        self.assertEqual(restored.snapshot.charts["HZ5017"].state, "ready")
        self.assertEqual(restored.series.rows["HZ5017"].trade_date, now.date())
        self.assertEqual(restored.series.rows, service.series.rows)
        self.assertNotIn("points", restored.snapshot.model_dump_json())

    async def test_close_flushes_updates_inside_throttle_window(self):
        today = datetime.now(SHANGHAI).date()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            service = MarketService(
                EmptySource(),
                "test",
                cache_dir=path,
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
                saved = SnapshotCache(path).load("test")
                assert saved is not None
                assert saved.state.breadth.movers is not None
                self.assertEqual(saved.state.breadth.movers.up, 20)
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

    def test_cache_miss_is_quiet_but_invalid_files_name_the_source(self):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        cache = SnapshotCache(directory)
        with self.assertNoLogs("ashboard.cache", "WARNING"):
            self.assertIsNone(cache.load("eltdx"))
        cache.path.write_bytes(b"{")
        with self.assertLogs("ashboard.cache", "WARNING") as logs:
            self.assertIsNone(cache.load("eltdx"))
        self.assertIn("eltdx", logs.output[0])
        self.assertIn("market.json", logs.output[0])

    def test_single_cache_survives_holiday_and_expires_after_next_session(self):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        cache = SnapshotCache(directory)
        now = datetime(2026, 12, 31, 15, tzinfo=SHANGHAI)
        state = MarketState(source="test", generated_at=now, trade_date=now.date())
        with patch("ashboard.cache.datetime") as clock:
            clock.now.return_value = datetime(2027, 1, 4, 8, tzinfo=SHANGHAI)
            cache.store(CachedMarket(state=state, series={}))
            self.assertIsNotNone(cache.load("test"))
            self.assertIsNone(cache.load("other"))
            clock.now.return_value = datetime(2027, 1, 5, 8, tzinfo=SHANGHAI)
            self.assertIsNone(cache.load("test"))
            state.trade_date = clock.now.return_value.date()
            cache.store(CachedMarket(state=state, series={}))
            self.assertIsNotNone(cache.load("test"))
            self.assertEqual(list(directory.iterdir()), [cache.path])

    async def test_weekend_preserves_late_collectors_and_waits_for_session_confirmation(
        self,
    ):
        previous = previous_trading_day(datetime.now(SHANGHAI).date())
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            service = MarketService(
                EmptySource(),
                "test",
                cache_dir=path,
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
            )
            assert restored.snapshot.breadth.movers is not None
            self.assertEqual(restored.snapshot.breadth.movers.up, 123)
            await restored._publish(
                Observation(breadth=BreadthCounts(movers=UpDownCount(up=456, down=0)))
            )
            await restored.close()
            loaded = SnapshotCache(path).load("test")
            assert loaded is not None
            assert loaded.state.breadth.movers is not None
            self.assertEqual(loaded.state.breadth.movers.up, 123)


if __name__ == "__main__":
    unittest.main()
