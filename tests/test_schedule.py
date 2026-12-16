import unittest
from datetime import datetime
from zoneinfo import ZoneInfo

from ashboard.schedule import MAINLAND_FEEDS, market_schedule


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
        self.assertEqual(market_schedule("index quotes", close), (False, 238500))

    def test_market_history_checks_once_before_the_auction(self):
        now = datetime(2026, 12, 14, 9, 13, tzinfo=ZoneInfo("Asia/Shanghai"))
        for minute in (13, 14):
            self.assertEqual(
                market_schedule(
                    "market history", now.replace(minute=minute), prewarm=True
                ),
                (False, 60),
            )
        self.assertEqual(
            market_schedule("index quotes", now, prewarm=True), (False, 120)
        )

    def test_opening_feeds_poll_through_the_auction_gap(self):
        now = datetime(2026, 12, 14, 9, 15, tzinfo=ZoneInfo("Asia/Shanghai"))
        for name in MAINLAND_FEEDS:
            for minute, duration in ((15, 8100), (25, 7500), (29, 7260), (30, 7200)):
                self.assertEqual(
                    market_schedule(name, now.replace(minute=minute), prewarm=True),
                    (True, duration),
                )
        self.assertEqual(
            market_schedule("rankings", now.replace(minute=25)), (False, 300)
        )

    def test_collector_wakes_for_connections_without_opening_the_market(self):
        now = datetime(2026, 12, 14, 12, 59, tzinfo=ZoneInfo("Asia/Shanghai"))
        for name in MAINLAND_FEEDS:
            self.assertEqual(market_schedule(name, now, prewarm=True), (False, 30))
            self.assertEqual(
                market_schedule(name, now.replace(second=30), prewarm=True), (False, 30)
            )
            self.assertEqual(market_schedule(name, now), (False, 60))
        for name in ("stock quotes", "rankings"):
            self.assertEqual(market_schedule(name, now, prewarm=True), (False, 60))
        self.assertGreater(
            market_schedule("index quotes", now.replace(day=13), prewarm=True)[1], 3600
        )

    def test_separate_asian_sessions(self):
        now = datetime(2026, 12, 11, 8, 30, tzinfo=ZoneInfo("Asia/Shanghai"))
        self.assertTrue(market_schedule("N225", now)[0])
        self.assertTrue(market_schedule("KS11", now)[0])
        self.assertFalse(market_schedule("TWII", now)[0])
        self.assertFalse(market_schedule("Hong Kong", now)[0])


if __name__ == "__main__":
    unittest.main()
