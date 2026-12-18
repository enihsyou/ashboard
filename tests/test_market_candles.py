import unittest
from datetime import date, datetime, timedelta
from unittest.mock import patch

from ashboard.history import Minutes
from ashboard.models import FlowPoint
from ashboard.sources.market_candles import funding_candles


class MarketCandleTests(unittest.TestCase):
    def test_negative_flow_and_missing_session(self):
        days = [date(2026, 12, i) for i in (14, 15, 16, 17, 18)]
        points = []
        for i in range(240):
            at = datetime(2026, 12, 18, 9, 31) + timedelta(
                minutes=i + (90 if i >= 120 else 0)
            )
            points.append(FlowPoint(time=at.strftime("%H:%M"), main_net=-i))
        points[90].main_net = 200
        full = Minutes(funding=points)
        with patch.object(Minutes, "read", return_value=full):
            rows = funding_candles(days)
            self.assertEqual([row.date for row in rows], days)
            self.assertEqual(
                (rows[0].open, rows[0].high, rows[0].low, rows[0].close),
                (0, 200, -239, -239),
            )
        with patch.object(
            Minutes, "read", side_effect=[full, Minutes(funding=points[1:])]
        ):
            self.assertEqual(funding_candles(days), rows[-1:])
