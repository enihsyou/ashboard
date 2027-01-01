import asyncio
import unittest
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from eltdx import TdxClient
from fastapi import HTTPException

from ashboard.api import securities as dashboard
from ashboard.cache_utils import SingleFlightCache
from ashboard.calendar import SHANGHAI
from ashboard.models import SecurityRef
from ashboard.sources.eltdx import EltdxSource
from tests.metric_samples import cache_waiter, expect_lookups


class StockClient:
    def __init__(self):
        self.helpers = self
        self.closed = False

    def latest_stock_list(self):
        return [
            SimpleNamespace(market_id=0, full_code="sz000001", name="平安银行"),
            SimpleNamespace(market_id=2, full_code="bj920001", name="北交所"),
        ]

    def close(self):
        self.closed = True


class StockListTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(
            patch.object(
                dashboard, "_stock_catalog", SingleFlightCache("stock_catalog", 1)
            )
        )

    async def test_concurrent_catalog_reads_share_one_load(self):
        expect_lookups(self, "stock_catalog", load=1, wait=1)
        waiting = cache_waiter(self, "stock_catalog")
        rows = [SecurityRef(symbol="sh600000", name="浦发银行", kind="stock")]
        with patch.object(
            dashboard.source.queries,
            "read_stock_list",
            side_effect=lambda: waiting.wait(2) and rows,
        ) as read:
            results = await asyncio.gather(
                dashboard.stock_catalog(), dashboard.stock_catalog()
            )
        self.assertEqual(results, [rows, rows])
        read.assert_called_once()

    async def test_search_uses_daily_cache(self):
        rows = [
            SecurityRef(symbol=f"sz0000{i:02d}", name=f"Bank {i}", kind="stock")
            for i in range(10)
        ]
        rows.append(SecurityRef(symbol="sh600000", name="浦发银行", kind="stock"))
        with patch.object(
            dashboard.source.queries, "read_stock_list", return_value=rows
        ) as read:
            self.assertEqual(
                await dashboard.catalog(kind="stock"),
                rows,
            )
            self.assertEqual(await dashboard.catalog(kind="stock", q="BANK"), rows[:8])
            self.assertEqual(
                await dashboard.catalog(kind="stock", q="SZ", limit=3), rows[:3]
            )
            self.assertEqual(await dashboard.catalog(kind="stock", q="银行"), rows[-1:])
            self.assertEqual(await dashboard.catalog(kind="stock", q="missing"), [])
            self.assertEqual(read.call_count, 1)

    def test_source_reads_names_and_releases_client(self):
        source = EltdxSource()
        client = StockClient()
        self.enterContext(patch.object(TdxClient, "from_hosts", return_value=client))
        self.assertEqual(
            source.queries.read_stock_list(),
            [SecurityRef(symbol="sz000001", name="平安银行", kind="stock")],
        )
        self.assertTrue(client.closed)

    async def test_endpoint_loads_once_and_retries_failure(self):
        expect_lookups(self, "stock_catalog", memory=1, load=4)
        clock = self.enterContext(patch.object(dashboard, "datetime", wraps=datetime))
        self.enterContext(patch("ashboard.cache_utils.monotonic", return_value=0))
        clock.now.return_value = datetime(2026, 12, 11, 23, 59, tzinfo=SHANGHAI)
        rows = [SecurityRef(symbol="sh600000", name="浦发银行", kind="stock")]
        with patch.object(
            dashboard.source.queries, "read_stock_list", side_effect=[None, [], rows]
        ) as read:
            for _ in range(2):
                with self.assertRaises(HTTPException) as error:
                    await dashboard.catalog(kind="stock")
                self.assertEqual(error.exception.status_code, 503)
            self.assertEqual(
                await dashboard.catalog(kind="stock"),
                rows,
            )
            self.assertEqual(
                await dashboard.catalog(kind="stock"),
                rows,
            )
            self.assertEqual(read.call_count, 3)
            dashboard._stock_catalog.expire(59)
            self.assertEqual(dashboard._stock_catalog.count_points(len), 1)
            dashboard._stock_catalog.expire(60)
            self.assertEqual(dashboard._stock_catalog.count_points(len), 0)
            clock.now.return_value += timedelta(minutes=1)
            read.side_effect = None
            read.return_value = rows
            self.assertEqual(
                await dashboard.catalog(kind="stock"),
                rows,
            )
            self.assertEqual(read.call_count, 4)


if __name__ == "__main__":
    unittest.main()
