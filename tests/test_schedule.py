import unittest
from datetime import datetime
from zoneinfo import ZoneInfo

from ashboard.schedule import market_schedule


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
        self.assertEqual(
            market_schedule("index quotes", datetime(2026, 12, 11, 15, tzinfo=zone)),
            (False, 238500),
        )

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

    def test_separate_asian_sessions(self):
        now = datetime(2026, 12, 11, 8, 30, tzinfo=ZoneInfo("Asia/Shanghai"))
        self.assertTrue(market_schedule("N225", now)[0])
        self.assertTrue(market_schedule("KS11", now)[0])
        self.assertFalse(market_schedule("TWII", now)[0])
        self.assertFalse(market_schedule("Hong Kong", now)[0])

    def test_futures_chicago_time_and_weekend(self):
        zone = ZoneInfo("America/Chicago")
        self.assertEqual(
            market_schedule("global", datetime(2026, 12, 11, 15, 59, tzinfo=zone)),
            (True, 60),
        )
        self.assertEqual(
            market_schedule("global", datetime(2026, 12, 11, 16, tzinfo=zone)),
            (False, 176400),
        )
        self.assertEqual(
            market_schedule("global", datetime(2026, 7, 12, 16, 59, tzinfo=zone)),
            (False, 60),
        )


if __name__ == "__main__":
    unittest.main()
