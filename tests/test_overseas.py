from datetime import datetime
from unittest import TestCase
from unittest.mock import patch

from ashboard.api.charts import meta
from ashboard.calendar import SHANGHAI, market_schedule, session_changes
from ashboard.sources.eastmoney import Trends
from ashboard.sources.overseas import read_apac_quote


class OverseasTests(TestCase):
    def setUp(self) -> None:
        clock = self.enterContext(
            patch("ashboard.sources.overseas.datetime", wraps=datetime)
        )
        clock.now.return_value = datetime(2026, 12, 11, 10, 0, tzinfo=SHANGHAI)
        self.primary = self.enterContext(
            patch("ashboard.sources.eastmoney.read_trends", return_value=None)
        )

    def test_periods_are_dated_and_bad_metadata_does_not_discard_prices(self):
        self.enterContext(patch("ashboard.calendar.observed", {}))
        today = datetime(2026, 12, 11, 10, tzinfo=SHANGHAI)
        early = [{"b": 202612110800, "e": 202612111000}]
        self.primary.return_value = Trends(
            100, [(today.replace(day=10), 102)], periods=early
        )
        read_apac_quote("KS11")
        self.assertNotIn("KR", session_changes(today.date()))
        self.primary.return_value = Trends(
            100, [(today, 102)], periods=[{"b": 202612100800, "e": 202612101000}]
        )
        with self.assertLogs("ashboard.sources.overseas", "WARNING"):
            self.assertEqual(read_apac_quote("KS11").quote.price, 102)
        self.assertTrue(market_schedule("KS11", today)[0])
        self.primary.return_value = Trends(100, [(today, 102)], periods=early)
        self.assertEqual(read_apac_quote("KS11").quote.feed.state, "closed")
        self.assertFalse(market_schedule("KS11", today)[0])
        self.assertEqual(session_changes(today.date())["KR"].sessions, [(480, 600)])
        self.assertTrue(market_schedule("KS11", today.replace(day=14))[0])

    def test_nikkei_keeps_session_endpoints_and_latest_day(self):
        day = datetime(2026, 12, 11, tzinfo=SHANGHAI)
        self.primary.return_value = Trends(
            100,
            [
                (day.replace(day=10, hour=14), 100),
                (day.replace(hour=11, minute=30), 104),
                (day.replace(hour=10, minute=30), 101),
                (day.replace(hour=11), 102),
                (day.replace(hour=11, minute=30), 105),
            ],
        )
        chart = read_apac_quote("N225")
        self.assertEqual(meta().sessions["JP"], [(480, 630), (690, 870)])
        self.assertEqual(
            [(p.time, p.price) for p in chart.points], [("10:30", 101), ("11:30", 105)]
        )
        self.assertEqual(chart.quote.change, 5)

    def test_filters_out_of_session_rows_before_pricing(self):
        day = datetime(2026, 12, 11, tzinfo=SHANGHAI)
        for symbol, end in (("N225", (14, 30)), ("KS11", (14, 30)), ("TWII", (13, 30))):
            close = day.replace(hour=end[0], minute=end[1])
            self.primary.return_value = Trends(
                100, [(day, 999), (close, 102), (day.replace(hour=16), 888)]
            )
            chart = read_apac_quote(symbol)
            self.assertEqual([p.price for p in chart.points], [102])
            self.assertEqual(chart.quote.feed.as_of, close)
            self.assertEqual(chart.quote.change_pct, 2)

    def test_missing_or_out_of_session_trends_are_unavailable(self):
        midnight = datetime(2026, 12, 11, tzinfo=SHANGHAI)
        for trends in (None, Trends(100, [(midnight, 102)])):
            self.primary.return_value = trends
            for symbol in ("HZ5017", "N225", "KS11", "TWII"):
                chart = read_apac_quote(symbol)
                self.assertEqual(chart.chart_state, "failed")
                self.assertEqual(chart.quote.feed.state, "unavailable")
                self.assertIsNone(chart.quote.feed.as_of)
                self.assertIsNone(chart.quote.price)
