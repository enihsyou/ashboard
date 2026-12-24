from datetime import date, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from ashboard import calendar
from ashboard.calendar import SHANGHAI, market_schedule, quote_status, session_changes
from ashboard.closing import deadlines
from ashboard.scheduler import _CollectionSchedule
from ashboard.sources.holidays import parse_calendar, refresh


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
        self.enterContext(
            patch.object(calendar, "holidays", parse_calendar(sample(), 2026))
        )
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
        self.assertEqual(session_changes(friday.date())["HK"].sessions, [])
        self.assertEqual(quote_status(friday, noon, calendar.HONG_KONG), "closed")
        self.assertFalse(session_changes(monday.date()))

    def test_mainland_holiday_includes_end_and_disables_prewarm(self):
        now = datetime(2026, 10, 7, 9, 29, 45, tzinfo=SHANGHAI)
        self.assertEqual(
            _CollectionSchedule("index quotes", 5).window(now, True)[:2], (False, False)
        )
        self.assertFalse(market_schedule("stock quotes", now.replace(hour=10))[0])
        self.assertEqual(calendar.trading_phase(now, now), "closed")
        self.assertTrue(market_schedule("index quotes", now.replace(day=8))[0])

    def test_calendar_cache_survives_failure_and_partial_results(self):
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
            for failure in (OSError("offline"), {"result": {"count": 1, "data": []}}):
                fetch.side_effect = [failure]
                with self.assertLogs("ashboard.sources.holidays", "WARNING"):
                    refresh(path, today.replace(day=25))
                self.assertIn(("HK", today), calendar.holidays)
