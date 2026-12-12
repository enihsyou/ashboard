import asyncio
import unittest
from datetime import date, timedelta
from types import SimpleNamespace
from typing import cast
from unittest.mock import patch

from eltdx import TdxClient
from fastapi import HTTPException

from ashboard import app as dashboard
from ashboard.sources.eltdx import EltdxSource


class StockClient:
    def __init__(self):
        self.helpers = self
        self.closed = False

    def latest_stock_list(self):
        return [SimpleNamespace(full_code="sz000001", name="平安银行")]

    def close(self):
        self.closed = True


class StockListTests(unittest.TestCase):
    def test_source_reads_names_and_releases_client(self):
        source = EltdxSource()
        client = StockClient()
        source._mainland["stock list"] = cast(TdxClient, client)
        self.assertEqual(
            source.read_stock_list(), [{"symbol": "sz000001", "name": "平安银行"}]
        )
        self.assertTrue(client.closed)
        self.assertNotIn("stock list", source._mainland)

    def test_endpoint_loads_once_and_retries_failure(self):
        saved = dashboard.stock_list
        saved_date = dashboard.stock_list_date
        dashboard.stock_list = None
        self.addCleanup(setattr, dashboard, "stock_list", saved)
        self.addCleanup(setattr, dashboard, "stock_list_date", saved_date)
        rows = [{"symbol": "sh600000", "name": "浦发银行"}]
        with patch.object(
            dashboard.source, "read_stock_list", side_effect=[None, rows]
        ) as read:
            with self.assertRaises(HTTPException) as error:
                asyncio.run(dashboard.stocks())
            self.assertEqual(error.exception.status_code, 503)
            self.assertEqual(asyncio.run(dashboard.stocks()), rows)
            self.assertEqual(asyncio.run(dashboard.stocks()), rows)
            self.assertEqual(read.call_count, 2)
            dashboard.stock_list_date = date.today() - timedelta(days=1)
            read.side_effect = None
            read.return_value = rows
            self.assertEqual(asyncio.run(dashboard.stocks()), rows)
            self.assertEqual(read.call_count, 3)


if __name__ == "__main__":
    unittest.main()
