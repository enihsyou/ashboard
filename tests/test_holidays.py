from datetime import date, datetime
from unittest import TestCase
from unittest.mock import patch

from ashboard import calendar
from ashboard.calendar import (
    SHANGHAI,
    market_schedule,
    quote_status,
    session_changes,
)
from ashboard.closing import deadlines
from ashboard.holidays import scheduled_holiday
from ashboard.scheduler import _CollectionSchedule


class HolidayTests(TestCase):
    def setUp(self):
        self.enterContext(patch.object(calendar, "observed", {}))

    def test_half_day_skips_afternoon_and_christmas_but_not_mainland(self):
        noon = datetime(2026, 12, 24, 12, tzinfo=SHANGHAI)
        monday = datetime(2026, 12, 28, 9, 30, tzinfo=SHANGHAI)
        self.assertEqual(
            market_schedule("Hong Kong", noon), (False, (monday - noon).total_seconds())
        )
        changes = session_changes(noon.date())
        self.assertEqual(changes["HK"].sessions, [(570, 720)])
        self.assertEqual(changes["HK"].holiday, "平安夜")
        self.assertIn("Hong Kong", deadlines(noon)[noon.replace(minute=1)])
        self.assertFalse(
            any(
                "Hong Kong" in names and stamp.date() < monday.date()
                for stamp, names in deadlines(noon.replace(minute=2)).items()
            )
        )
        friday = noon.replace(day=25, hour=10)
        self.assertTrue(market_schedule("index quotes", friday)[0])
        self.assertTrue(market_schedule("N225", friday)[0])
        self.assertFalse(market_schedule("Hong Kong", friday)[0])
        self.assertFalse(market_schedule("KS11", friday)[0])
        self.assertFalse(market_schedule("TWII", friday)[0])
        friday_changes = session_changes(friday.date())
        self.assertEqual(friday_changes["HK"].sessions, [])
        self.assertEqual(friday_changes["HK"].holiday, "圣诞节")
        self.assertEqual(friday_changes["KR"].sessions, [])
        self.assertEqual(friday_changes["KR"].holiday, "Christmas Day")
        self.assertEqual(friday_changes["TW"].sessions, [])
        self.assertEqual(friday_changes["TW"].holiday, "行宪纪念日")
        self.assertNotIn("CN", friday_changes)
        self.assertNotIn("JP", friday_changes)
        self.assertEqual(quote_status(friday, noon, calendar.HONG_KONG), "closed")
        self.assertEqual(quote_status(friday, noon, calendar.CALENDARS["KR"]), "closed")
        self.assertEqual(quote_status(friday, noon, calendar.CALENDARS["TW"]), "closed")
        self.assertFalse(session_changes(monday.date()))

    def test_exchange_calendars_cover_all_five_markets_and_filter_weekends(self):
        self.assertEqual(scheduled_holiday("CN", date(2026, 10, 1)), ("国庆节", False))
        self.assertIsNotNone(scheduled_holiday("CN", date(2026, 10, 7)))
        self.assertEqual(scheduled_holiday("HK", date(2026, 12, 24)), ("平安夜", True))
        self.assertEqual(
            scheduled_holiday("HK", date(2026, 12, 31)), ("新年前夕", True)
        )
        self.assertEqual(scheduled_holiday("JP", date(2026, 1, 1)), ("元日", False))
        self.assertEqual(
            scheduled_holiday("JP", date(2026, 12, 31)), ("銀行休業日", False)
        )
        self.assertIsNone(scheduled_holiday("JP", date(2026, 1, 3)))
        self.assertEqual(
            scheduled_holiday("KR", date(2026, 12, 25)), ("Christmas Day", False)
        )
        self.assertEqual(
            scheduled_holiday("KR", date(2026, 12, 31)), ("End of Year Holiday", False)
        )
        self.assertEqual(
            scheduled_holiday("TW", date(2026, 2, 12)),
            ("无交易（仅办理结算交割）", False),
        )
        self.assertEqual(
            scheduled_holiday("TW", date(2026, 12, 25)), ("行宪纪念日", False)
        )

    def test_auction_and_lunch_choose_different_warmup_actions(self):
        schedule = _CollectionSchedule("index quotes", 5)
        auction = datetime(2026, 12, 24, 9, 29, 30, tzinfo=SHANGHAI)
        lunch = auction.replace(hour=12, minute=59)
        self.assertEqual(schedule.window(auction, False).action, "snapshot")
        self.assertEqual(schedule.window(lunch, False).action, "preconnect")
        for opening in (auction, lunch):
            window = schedule.window(opening, True)
            self.assertEqual(window.action, "stream")
            self.assertTrue(window.warming)
            self.assertEqual(window.duration, 7230)

    def test_mainland_holiday_includes_end_and_disables_prewarm(self):
        now = datetime(2026, 10, 7, 9, 29, 45, tzinfo=SHANGHAI)
        window = _CollectionSchedule("index quotes", 5).window(now, True)
        self.assertEqual(window.action, "closing")
        self.assertFalse(window.warming)
        self.assertFalse(market_schedule("security quotes", now.replace(hour=10))[0])
        self.assertEqual(calendar.trading_phase(now, now), "closed")
        self.assertTrue(market_schedule("index quotes", now.replace(day=8))[0])
