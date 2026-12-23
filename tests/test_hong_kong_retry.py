import unittest
from unittest.mock import Mock, patch

from pydantic import MISSING

from ashboard.scheduler import _CollectionSchedule
from ashboard.sources.eltdx import EltdxSource


class HongKongRetryTests(unittest.TestCase):
    def test_quote_timeout_reconnects_and_retries_during_break(self):
        source = EltdxSource()
        client = Mock()
        client.get_instrument_quote.side_effect = TimeoutError("timed out")
        self.enterContext(
            patch("ashboard.sources.clients.ExTdxClient", return_value=client)
        )
        collector = source.collectors()["Hong Kong"]
        self.enterContext(
            patch("ashboard.sources.eastmoney.read_trends", return_value=None)
        )
        with self.assertLogs("ashboard.sources.clients", "WARNING"):
            update = collector.read()
        assert update is not None
        self.assertTrue(update._read_failed)
        assert update.hong_kong is not MISSING
        self.assertEqual(update.hong_kong.symbol, "HZ5017")
        client.close.assert_called_once()
        schedule = _CollectionSchedule("Hong Kong", collector.interval)
        with patch("ashboard.scheduler.market_schedule", return_value=(False, 3600)):
            self.assertEqual(
                [schedule.delay(3, 3603, update._read_failed) for _ in range(4)],
                [27, 27, 27, 3600],
            )
            self.assertEqual(schedule.delay(1, 3601, False), 3600)
            self.assertEqual(schedule.delay(1, 3601, True), 29)
