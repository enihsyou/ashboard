import unittest
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from ashboard.cache import SnapshotCache
from ashboard.calendar import SHANGHAI
from ashboard.closing import deadlines, finish
from ashboard.history import HistoryArchive, Minutes
from ashboard.models import (
    BreadthPoint,
    Feed,
    FlowPoint,
    Funding,
    MarketSnapshot,
    PricePoint,
    Quote,
    TurnoverPoint,
)
from ashboard.series import coalesce_series, prefer_present


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.now = datetime.now(SHANGHAI).replace(
            hour=10, minute=2, second=0, microsecond=0
        )
        self.day = self.now.date()
        self.archive = HistoryArchive(self.root / "history")
        self.path = self.archive.directory / f"{self.day}.jsonl"
        feed = Feed(status="live", as_of=self.now)
        self.data = MarketSnapshot(
            source="eltdx",
            generated_at=self.now,
            trade_date=self.day,
            funding=Funding(
                feed=feed,
                points=[
                    FlowPoint(time="10:00", main_net=1),
                    FlowPoint(time="10:02", main_net=3),
                ],
            ),
            indexes=[
                Quote(
                    symbol="sh000001",
                    name="上证",
                    market="沪",
                    currency="CNY",
                    chart_feed=feed,
                    points=[
                        PricePoint(time="10:00", price=100, momentum=0),
                        PricePoint(time="10:02", price=101, momentum=-2),
                    ],
                )
            ],
        )
        self.data.breadth.points = [
            BreadthPoint(time=t, up=8, down=9) for t in ("10:00", "10:02")
        ]
        self.data.turnover.points = [
            TurnoverPoint(time=t, total=20, minute=1) for t in ("10:00", "10:02")
        ]

    def test_revisions_have_explicit_null_policy_and_keep_prior_snapshot(self):
        prior = PricePoint(time="09:31", price=100, momentum=2, leading_value=90)
        changed = PricePoint(time="09:31", price=101, momentum=0)
        tail = PricePoint(time="09:32", price=102)
        merged = coalesce_series(
            [prior, tail], [changed], key=lambda p: p.time, merge=prefer_present
        )
        self.assertEqual(
            merged,
            [PricePoint(time="09:31", price=101, momentum=0, leading_value=90), tail],
        )
        self.assertEqual(
            coalesce_series([prior], [changed], key=lambda p: p.time), [changed]
        )
        self.assertIsNone(changed.leading_value)
        self.assertEqual(prior.momentum, 2)

    def test_corrections_survive_restart_without_duplicate_appends(self):
        cache = SnapshotCache(self.root / "cache", self.archive.directory)
        self.archive.record(self.data, self.now)
        cache.store(self.data)
        self.data.funding.points[0].main_net = 8
        self.data.indexes[0].points[0].momentum = -3
        self.data.indexes[0].points[0].price = 102
        self.data.breadth.points[0].up = 0
        self.data.turnover.points[0].total = 42
        self.archive.record(self.data, self.now)
        cache.store(self.data)
        before = self.path.read_bytes()
        restarted = HistoryArchive(self.archive.directory)
        restarted.record(self.data, self.now)
        self.assertEqual(self.path.read_bytes(), before)
        restored = SnapshotCache(cache.directory, self.archive.directory).load("eltdx")
        assert restored
        self.assertEqual(restored.indexes[0].points, self.data.indexes[0].points)
        self.assertEqual(restored.funding.points, self.data.funding.points)
        self.assertEqual(restored.breadth.points, self.data.breadth.points)
        self.assertEqual(restored.turnover.points, self.data.turnover.points)

    def test_incremental_restart_holes_and_file_loss(self):
        self.archive.record(self.data, self.now)
        original = self.path.read_bytes()
        self.assertNotIn(b"10:02", original)
        self.assertNotIn(b"price", original)
        self.assertEqual(Minutes.read(self.path).momentum, {"sh000001": {"10:00": 0}})
        restarted = HistoryArchive(self.archive.directory)
        self.data.funding.points[-1].main_net = 4
        restarted.record(self.data, self.now)
        self.assertEqual(original, self.path.read_bytes())
        self.data.funding.points.insert(1, FlowPoint(time="10:01", main_net=2))
        restarted.record(self.data, self.now)
        self.assertTrue(self.path.read_bytes().startswith(original))
        with self.path.open("ab") as f:
            f.write(b'{"funding":[')
        close = self.now.replace(hour=15, minute=1)
        with self.assertLogs("ashboard.history", "WARNING") as logs:
            restarted.record(self.data, close)
            self.assertEqual(Minutes.read(self.path).funding, self.data.funding.points)
        self.assertIn(str(self.path), logs.output[0])
        self.assertIn("line 3", logs.output[0])
        self.path.write_bytes(b"")
        restarted.record(self.data, close)
        self.assertEqual(Minutes.read(self.path).funding, self.data.funding.points)

    def test_cache_and_archive_restore_separately(self):
        cache = SnapshotCache(self.root / "cache", self.archive.directory)
        self.archive.record(self.data, self.now)
        cache.store(self.data)
        prices = cache.directory / f"ashboard-{self.day}.jsonl"
        before = prices.read_bytes()
        self.assertNotIn(b"momentum", before)
        cache.store(self.data)
        self.assertEqual(prices.read_bytes(), before)
        restored = SnapshotCache(cache.directory, self.archive.directory).load("eltdx")
        assert restored
        self.assertEqual(restored.indexes[0].points, self.data.indexes[0].points)
        self.assertEqual(restored.funding.points, self.data.funding.points)
        self.assertEqual(restored.breadth.points, self.data.breadth.points)
        self.assertEqual(restored.turnover.points, self.data.turnover.points)
        self.path.write_bytes(b"")
        restored = cache.load("eltdx")
        assert restored
        self.assertIsNone(restored.indexes[0].points[0].momentum)
        self.assertEqual(len(restored.indexes[0].points), 2)

    def test_foreign_trading_date_and_late_backfill(self):
        stamp = self.now - timedelta(days=1)
        quote = Quote(
            symbol="N225",
            market="JP",
            currency="JPY",
            name="日经",
            previous_close=100,
            feed=Feed(as_of=stamp),
            points=[PricePoint(time="10:02", price=102)],
        )
        self.data.apac = [quote]
        self.archive.record(self.data, self.now)
        quote.points.insert(0, PricePoint(time="10:01", price=101))
        self.archive.record(self.data, self.now)
        self.assertFalse(Minutes.read(self.path).overseas)
        restored = MarketSnapshot(
            source="eltdx", trade_date=stamp.date(), generated_at=self.now
        )
        Minutes.read(self.archive.directory / f"{stamp.date()}.jsonl").restore(restored)
        self.assertEqual(restored.apac[0].points, quote.points)
        self.assertEqual(restored.apac[0].change_pct, 2)

    def test_closing_without_subscribers_and_lunch(self):
        friday = datetime(2026, 12, 18, 15, 0, tzinfo=SHANGHAI)
        times = deadlines(friday)
        self.assertEqual(times[friday.replace(minute=1)], ["funding", "index charts"])
        self.assertIn("Hong Kong", times[friday.replace(hour=16, minute=1)])
        self.assertEqual(min(deadlines(friday.replace(hour=17))).weekday(), 0)
        self.data.funding.feed.status = "closed"
        self.data.funding.points.append(FlowPoint(time="11:30", main_net=9))
        finish(self.archive, self.data, "funding", self.now.replace(hour=11, minute=31))
        self.assertEqual(Minutes.read(self.path).funding[-1].time, "11:30")
        self.data.funding.points.append(FlowPoint(time="15:00", main_net=11))
        with patch(
            "ashboard.closing.read_market_flow", return_value=self.data.funding
        ) as fetch:
            finish(
                self.archive,
                MarketSnapshot(source="eltdx", generated_at=self.now),
                "funding",
                self.now.replace(hour=15, minute=1),
            )
            fetch.assert_called_once()
        self.assertEqual(Minutes.read(self.path).funding[-1].main_net, 11)
