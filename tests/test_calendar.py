import unittest
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from ashboard.calendar import (
    CALENDARS,
    HONG_KONG,
    MAINLAND,
    SHANGHAI,
    bar_index,
    mainland_label,
    market_schedule,
    quote_status,
    trade_minute,
    trading_phase,
)

OPENING_FEEDS = (
    "index quotes",
    "index charts",
    "index funding",
    "market history",
    "breadth counts",
)


class MarketScheduleTests(unittest.TestCase):
    def test_clock_export_and_session_boundaries(self):
        self.assertEqual(
            {k: clock.sessions_minutes() for k, clock in CALENDARS.items()},
            {
                "CN": [(570, 690), (780, 900)],
                "HK": [(570, 720), (780, 960)],
                "JP": [(480, 630), (690, 870)],
                "KR": [(480, 870)],
                "TW": [(540, 810)],
            },
        )
        self.assertEqual(MAINLAND.sessions_minutes(include_auction=True)[0], (555, 565))
        day = datetime(2026, 12, 14, tzinfo=SHANGHAI)
        for market in CALENDARS.values():
            for session in market.continuous:
                start = datetime.combine(day, session.start, SHANGHAI)
                end = datetime.combine(day, session.end, SHANGHAI)
                self.assertEqual(trading_phase(start, start, market), "open")
                self.assertEqual(
                    trading_phase(end, start, market),
                    "break" if end.time() != market.close else "closed",
                )
                self.assertTrue(market.contains_minute(end))
                self.assertFalse(market.contains_minute(end + timedelta(minutes=1)))
                self.assertEqual(quote_status(end, end, market), "closed")
                self.assertEqual(quote_status(start, None, market), "partial")
                self.assertEqual(
                    quote_status(start + timedelta(minutes=2), start, market), "live"
                )
                self.assertEqual(
                    quote_status(start + timedelta(seconds=121), start, market),
                    "delayed",
                )
                self.assertEqual(
                    quote_status(start, start, market, delayed=True), "delayed"
                )
                self.assertEqual(
                    quote_status(start - timedelta(days=1), start, market), "closed"
                )
        self.assertEqual(trading_phase(day.replace(hour=9, minute=25), None), "preopen")

    def test_bar_ends_and_ticks_have_distinct_lunch_semantics(self):
        start = datetime(2026, 12, 14, 13, tzinfo=SHANGHAI)
        self.assertEqual(mainland_label("13:00"), "11:30")
        self.assertEqual(bar_index(start), 119)
        self.assertEqual(bar_index(start.replace(minute=1)), 120)
        self.assertIsNone(bar_index(start.replace(hour=12)))
        self.assertTrue(HONG_KONG.contains_minute(start))
        self.assertEqual(trade_minute(780), "13:01")
        self.assertEqual(trade_minute(690), "11:30")
        self.assertIsNone(trade_minute(720))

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
        for name in OPENING_FEEDS:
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
        for name in OPENING_FEEDS:
            self.assertEqual(market_schedule(name, now, prewarm=True), (False, 30))
            self.assertEqual(
                market_schedule(name, now.replace(second=30), prewarm=True), (False, 30)
            )
            self.assertEqual(market_schedule(name, now), (False, 60))
        for name in ("security quotes", "rankings"):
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
