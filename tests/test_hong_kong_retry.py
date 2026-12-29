import unittest
from datetime import datetime
from unittest.mock import patch

from ashboard.calendar import SHANGHAI
from ashboard.scheduler import _CollectionSchedule
from ashboard.sources.eastmoney import Trends
from ashboard.sources.eltdx import EltdxSource


class HongKongRetryTests(unittest.TestCase):
    def test_failed_refresh_keeps_eastmoney_quote_and_time(self):
        read = EltdxSource().collectors()["HZ5017"].read
        stamp = datetime(2026, 12, 14, 10, 0, tzinfo=SHANGHAI)
        trends = Trends(100, [(stamp, 102)], {stamp: 18234})
        with patch(
            "ashboard.sources.eastmoney.read_trends", side_effect=[trends, None]
        ):
            first = read()
            second = read()
        assert first and second
        self.assertTrue(second.failed)
        quote = second.charts[0]
        self.assertEqual(quote.feed.scope, "东方财富")
        self.assertEqual(quote.feed.as_of, stamp)
        self.assertEqual(quote.price, 102)
        self.assertEqual(quote.points, first.charts[0].points)

    def test_missing_trends_retry_during_break(self):
        collector = EltdxSource().collectors()["HZ5017"]
        with patch("ashboard.sources.eastmoney.read_trends", return_value=None):
            update = collector.read()
        assert update is not None
        self.assertTrue(update.failed)
        self.assertEqual(update.charts[0].symbol, "HZ5017")
        self.assertEqual(update.charts[0].feed.state, "unavailable")
        schedule = _CollectionSchedule("HZ5017", collector.interval)
        with patch("ashboard.scheduler.market_schedule", return_value=(False, 3600)):
            self.assertEqual(
                [schedule.delay(3, 3603, update.failed) for _ in range(4)],
                [27, 27, 27, 3600],
            )
            self.assertEqual(schedule.delay(1, 3601, False), 3600)
            self.assertEqual(schedule.delay(1, 3601, True), 29)
