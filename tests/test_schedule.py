import unittest
from datetime import datetime
from unittest.mock import patch
from zoneinfo import ZoneInfo

from ashboard.schedule import market_schedule
from ashboard.service import _CollectionSchedule


class MarketScheduleTests(unittest.TestCase):
    def test_mainland_lunch_and_weekend(self):
        zone = ZoneInfo("Asia/Shanghai")
        self.assertEqual(
            market_schedule(
                "index quotes", datetime(2026, 12, 11, 11, 29, tzinfo=zone)
            ),
            (True, 60),
        )
        self.assertEqual(
            market_schedule(
                "index quotes", datetime(2026, 12, 11, 11, 30, tzinfo=zone)
            ),
            (False, 5400),
        )
        close = datetime(2026, 12, 11, 15, tzinfo=zone)
        self.assertEqual(market_schedule("market history", close), (False, 238500))
        self.assertEqual(market_schedule("index quotes", close), (False, 239105))

    def test_mainland_auction_and_open_boundaries(self):
        zone = ZoneInfo("Asia/Shanghai")
        for minute, expected in (
            (15, (True, 600)),
            (25, (False, 300)),
            (30, (True, 7200)),
        ):
            with self.subTest(minute=minute):
                now = datetime(2026, 12, 11, 9, minute, tzinfo=zone)
                self.assertEqual(market_schedule("market history", now), expected)

    def test_index_subscription_starts_at_continuous_trading(self):
        now = datetime(2026, 12, 14, 9, 15, tzinfo=ZoneInfo("Asia/Shanghai"))
        for name in ("index quotes", "breadth counts", "distribution"):
            self.assertEqual(market_schedule(name, now), (False, 605))
            snapshot = now.replace(minute=25, second=5)
            self.assertEqual(market_schedule(name, snapshot), (False, 295))
            self.assertEqual(
                market_schedule(name, now.replace(minute=28)), (False, 120)
            )
        self.assertEqual(
            market_schedule("index quotes", now.replace(minute=30)), (True, 7200)
        )

    def test_auction_retries_stop_on_success_or_after_three_failures(self):
        now = datetime(2026, 12, 14, 9, 26, tzinfo=ZoneInfo("Asia/Shanghai"))
        with patch("ashboard.service.datetime") as clock:
            clock.now.return_value = now
            schedule = _CollectionSchedule("index quotes", 1)
            self.assertEqual(
                [schedule.delay(0, 240, True) for _ in range(4)], [1, 1, 1, 210]
            )
            self.assertEqual(schedule.delay(0, 240, False), 210)
            clock.now.return_value = now.replace(hour=11, minute=30)
            self.assertEqual(schedule.delay(0, 5400, True), 5370)

    def test_collector_wakes_for_connections_without_opening_the_market(self):
        for hour, minute in [(9, 29), (12, 59)]:
            now = datetime(2026, 12, 14, hour, minute, tzinfo=ZoneInfo("Asia/Shanghai"))
            for name in (
                "index quotes",
                "index charts",
                "breadth counts",
                "market history",
            ):
                self.assertEqual(market_schedule(name, now, prewarm=True), (False, 30))
                warm = now.replace(second=30)
                self.assertEqual(market_schedule(name, warm, prewarm=True), (False, 30))
                self.assertEqual(market_schedule(name, now), (False, 60))
            for name in ("alert quotes", "distribution", "rankings"):
                self.assertEqual(market_schedule(name, now, prewarm=True), (False, 60))
            weekend = now.replace(day=13)
            self.assertGreater(
                market_schedule("index quotes", weekend, prewarm=True)[1], 3600
            )

    def test_separate_asian_sessions(self):
        now = datetime(2026, 12, 11, 8, 30, tzinfo=ZoneInfo("Asia/Shanghai"))
        self.assertTrue(market_schedule("N225", now)[0])
        self.assertTrue(market_schedule("KS11", now)[0])
        self.assertFalse(market_schedule("TWII", now)[0])
        self.assertFalse(market_schedule("Hong Kong", now)[0])


if __name__ == "__main__":
    unittest.main()
