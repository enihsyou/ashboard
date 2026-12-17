import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import patch

from eltdx import TdxClient
from fastapi import HTTPException, Response

from ashboard.api.stocks import stock_candles


class StockCandleTests(unittest.TestCase):
    def test_daily_prices_and_volume(self):
        bar = SimpleNamespace(
            time=datetime(2026, 12, 11, 11, 30),
            open=10,
            high=12,
            low=9,
            close=11,
            amount=123456,
            volume_lots=112.23,
        )
        with patch.object(TdxClient, "from_hosts") as connect:
            client = connect.return_value.__enter__.return_value
            client.bars.get.return_value.bars = (bar,)
            response = Response()
            rows = stock_candles("sh600000", response)
            client.bars.get.assert_called_once_with("sh600000", period="day", count=143)
            connect.return_value.__exit__.assert_called_once()
        self.assertEqual(rows[0].date, bar.time.date())
        self.assertEqual(rows[0].close, 11)
        self.assertEqual(rows[0].amount, 123456)
        self.assertEqual(rows[0].volume_lots, 112.23)

    def test_etf_daily_prices(self):
        with patch.object(TdxClient, "from_hosts") as connect:
            client = connect.return_value.__enter__.return_value
            client.bars.get.return_value.bars = ()
            with self.assertRaises(HTTPException):
                stock_candles("sh510300", Response())
            client.bars.get.assert_called_once_with("sh510300", period="day", count=143)

    def test_invalid_symbol_never_reaches_market(self):
        with patch.object(TdxClient, "from_hosts") as connect:
            with self.assertRaises(HTTPException) as error:
                stock_candles("bj920802", Response())
            self.assertEqual(error.exception.status_code, 404)
            connect.assert_not_called()
