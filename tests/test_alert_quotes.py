import unittest
from datetime import datetime
from unittest.mock import patch

from ashboard import app as dashboard
from ashboard.models import MarketSnapshot, Quote
from ashboard.schedule import SHANGHAI


class AlertQuoteTests(unittest.IsolatedAsyncioTestCase):
    async def test_alert_stream_forwards_quotes_and_closes_subscription(self):
        now = datetime(2026, 12, 11, 10, tzinfo=SHANGHAI)
        current = MarketSnapshot(
            source="test", generated_at=now, phase="open", trade_date="2026-12-11"
        )
        quote = Quote(symbol="sz000001", name="平安银行", price=12)
        closed = False

        async def updates(symbols, _deadline):
            nonlocal closed
            self.assertEqual(symbols, ["sz000001", "sh600000"])
            try:
                yield [quote]
            finally:
                closed = True

        with (
            patch.object(dashboard.market, "snapshot", current),
            patch.object(dashboard, "datetime") as clock,
            patch.object(dashboard.source, "stream_alert_quotes", updates),
        ):
            clock.now.return_value = now
            stream = dashboard.alert_quotes("sz000001,sh600000")
            self.assertEqual((await anext(stream)).data, [quote])
            await stream.aclose()
            self.assertTrue(closed)

    async def test_no_quotes_during_lunch_even_with_an_outdated_phase(self):
        now = datetime(2026, 12, 11, 12, tzinfo=SHANGHAI)
        current = MarketSnapshot(
            source="test", generated_at=now, phase="open", trade_date="2026-12-11"
        )
        with (
            patch.object(dashboard.market, "snapshot", current),
            patch.object(dashboard, "datetime") as clock,
            patch.object(dashboard.source, "stream_alert_quotes") as read,
            patch.object(dashboard.asyncio, "sleep", side_effect=TimeoutError) as sleep,
        ):
            clock.now.return_value = now
            with self.assertRaises(TimeoutError):
                await anext(dashboard.alert_quotes("sz000001"))
            read.assert_not_called()
            sleep.assert_awaited_once_with(3600)

    async def test_preview_combines_cached_chart_and_previous_close_when_closed(self):
        from datetime import date

        from fastapi import Response

        from ashboard.models import PricePoint

        day = date(2026, 12, 11)
        current = MarketSnapshot(
            source="test",
            generated_at=datetime.now(SHANGHAI),
            phase="closed",
            trade_date=day.isoformat(),
        )
        quote = Quote(symbol="sz000001", name="平安银行", previous_close=10)
        points = [PricePoint(time="10:00", price=11)]
        with (
            patch.object(dashboard.market, "snapshot", current),
            patch.object(dashboard.source, "read_anomaly_chart", return_value=points),
            patch.object(dashboard.source, "read_alert_quotes", return_value=[quote]),
        ):
            result = await dashboard.alert_preview(day, quote.symbol, Response())
            self.assertEqual(result.points, points)
            self.assertEqual(result.previous_close, 10)
