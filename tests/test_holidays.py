from datetime import date, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from ashboard import calendar
from ashboard.calendar import SHANGHAI, market_schedule, quote_status, session_changes
from ashboard.closing import deadlines
from ashboard.scheduler import _CollectionSchedule
from ashboard.sources.holidays import apac_holidays, parse_calendar, refresh


def sample():
    rows = [
        dict(MKT=market, SDATE=start, EDATE=end, HOLIDAY=name, XS=xs)
        for market, start, end, name, xs in [
            ("A股", "2026-10-01", "2026-10-07", "国庆节", None),
            ("港股", "2026-12-24", "2026-12-24", "圣诞前夕(13:00收市)", "1"),
            ("港股", "2026-12-25", "2026-12-25", "圣诞节", None),
            ("沪股通、深股通", "2026-12-25", "2026-12-25", "圣诞节", None),
        ]
    ]
    return {"result": {"count": len(rows), "data": rows}}


class HolidayTests(TestCase):
    def setUp(self):
        merged = {**apac_holidays(2026), **parse_calendar(sample(), 2026)}
        self.enterContext(patch.object(calendar, "holidays", merged))
        self.enterContext(patch.object(calendar, "observed", {}))

    def test_half_day_skips_afternoon_and_christmas_but_not_mainland(self):
        noon = datetime(2026, 12, 24, 12, tzinfo=SHANGHAI)
        monday = datetime(2026, 12, 28, 9, 30, tzinfo=SHANGHAI)
        self.assertEqual(
            market_schedule("Hong Kong", noon), (False, (monday - noon).total_seconds())
        )
        changes = session_changes(noon.date())
        self.assertEqual(changes["HK"].sessions, [(570, 720)])
        self.assertEqual(changes["HK"].holiday, "圣诞前夕")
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
        self.assertFalse(market_schedule("KS11", friday)[0])
        self.assertFalse(market_schedule("TWII", friday)[0])
        friday_changes = session_changes(friday.date())
        self.assertEqual(friday_changes["HK"].sessions, [])
        self.assertEqual(friday_changes["KR"].sessions, [])
        self.assertEqual(friday_changes["KR"].holiday, "Christmas Day")
        self.assertEqual(friday_changes["TW"].sessions, [])
        self.assertEqual(friday_changes["TW"].holiday, "行宪纪念日")
        self.assertNotIn("JP", friday_changes)
        self.assertEqual(quote_status(friday, noon, calendar.HONG_KONG), "closed")
        self.assertEqual(quote_status(friday, noon, calendar.CALENDARS["KR"]), "closed")
        self.assertEqual(quote_status(friday, noon, calendar.CALENDARS["TW"]), "closed")
        self.assertFalse(session_changes(monday.date()))

    def test_apac_holidays_cover_exchange_rules_and_filter_weekends(self):
        apac = apac_holidays(2026)
        self.assertEqual(apac[("JP", date(2026, 1, 1))], ("元日", False))
        self.assertEqual(apac[("JP", date(2026, 12, 31))], ("銀行休業日", False))
        self.assertNotIn(("JP", date(2026, 1, 3)), apac)
        self.assertEqual(apac[("KR", date(2026, 12, 25))], ("Christmas Day", False))
        self.assertEqual(
            apac[("KR", date(2026, 12, 31))], ("End of Year Holiday", False)
        )
        self.assertEqual(
            apac[("TW", date(2026, 2, 12))], ("无交易（仅办理结算交割）", False)
        )
        self.assertEqual(apac[("TW", date(2026, 12, 25))], ("行宪纪念日", False))

    def test_mainland_holiday_includes_end_and_disables_prewarm(self):
        now = datetime(2026, 10, 7, 9, 29, 45, tzinfo=SHANGHAI)
        self.assertEqual(
            _CollectionSchedule("index quotes", 5).window(now, True)[:2], (False, False)
        )
        self.assertFalse(market_schedule("stock quotes", now.replace(hour=10))[0])
        self.assertEqual(calendar.trading_phase(now, now), "closed")
        self.assertTrue(market_schedule("index quotes", now.replace(day=8))[0])

    def test_calendar_cache_survives_failure_and_keeps_apac_holidays(self):
        today = date(2026, 12, 24)
        with (
            TemporaryDirectory() as directory,
            patch("ashboard.sources.holidays.get_json", return_value=sample()) as fetch,
        ):
            path = Path(directory) / "holidays.json"
            refresh(path, today)
            calendar.holidays = {}
            refresh(path, today)
            fetch.assert_called_once()
            self.assertIn(("HK", today), calendar.holidays)
            self.assertIn(("KR", date(2026, 12, 25)), calendar.holidays)
            self.assertIn(("TW", date(2026, 12, 25)), calendar.holidays)
            for failure in (OSError("offline"), {"result": {"count": 1, "data": []}}):
                fetch.side_effect = [failure]
                with self.assertLogs("ashboard.sources.holidays", "WARNING"):
                    refresh(path, today.replace(day=25))
                self.assertIn(("HK", today), calendar.holidays)
                self.assertIn(("KR", date(2026, 12, 25)), calendar.holidays)
