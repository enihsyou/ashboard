import asyncio
import unittest
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from eltdx import TdxClient
from fastapi import HTTPException
from tests.metric_samples import expect_lookups

from ashboard.api import securities as dashboard
from ashboard.models import SecurityRef
from ashboard.sources.eltdx import EltdxSource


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


class StockListTests(unittest.TestCase):
    def test_search_uses_daily_cache(self):
        rows = [
            SecurityRef(symbol=f"sz0000{i:02d}", name=f"Bank {i}", kind="stock")
            for i in range(10)
        ]
        rows.append(SecurityRef(symbol="sh600000", name="浦发银行", kind="stock"))
        with (
            patch.object(dashboard, "stock_list", None),
            patch.object(dashboard, "stock_list_date", None),
            patch.object(
                dashboard.source.queries, "read_stock_list", return_value=rows
            ) as read,
        ):
            self.assertEqual(
                asyncio.run(
                    dashboard.catalog(
                        kind="stock",
                    )
                ),
                rows,
            )
            self.assertEqual(
                asyncio.run(dashboard.catalog(kind="stock", q="BANK")), rows[:8]
            )
            self.assertEqual(
                asyncio.run(dashboard.catalog(kind="stock", q="SZ", limit=3)), rows[:3]
            )
            self.assertEqual(
                asyncio.run(dashboard.catalog(kind="stock", q="银行")), rows[-1:]
            )
            self.assertEqual(
                asyncio.run(dashboard.catalog(kind="stock", q="missing")), []
            )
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

    def test_endpoint_loads_once_and_retries_failure(self):
        expect_lookups(self, "stock_catalog", memory=1, load=4)
        saved = dashboard.stock_list
        saved_date = dashboard.stock_list_date
        dashboard.stock_list = None
        self.addCleanup(setattr, dashboard, "stock_list", saved)
        self.addCleanup(setattr, dashboard, "stock_list_date", saved_date)
        rows = [SecurityRef(symbol="sh600000", name="浦发银行", kind="stock")]
        with patch.object(
            dashboard.source.queries, "read_stock_list", side_effect=[None, [], rows]
        ) as read:
            for _ in range(2):
                with self.assertRaises(HTTPException) as error:
                    asyncio.run(
                        dashboard.catalog(
                            kind="stock",
                        )
                    )
                self.assertEqual(error.exception.status_code, 503)
            self.assertEqual(
                asyncio.run(
                    dashboard.catalog(
                        kind="stock",
                    )
                ),
                rows,
            )
            self.assertEqual(
                asyncio.run(
                    dashboard.catalog(
                        kind="stock",
                    )
                ),
                rows,
            )
            self.assertEqual(read.call_count, 3)
            dashboard.stock_list_date = date.today() - timedelta(days=1)
            read.side_effect = None
            read.return_value = rows
            self.assertEqual(
                asyncio.run(
                    dashboard.catalog(
                        kind="stock",
                    )
                ),
                rows,
            )
            self.assertEqual(read.call_count, 4)


if __name__ == "__main__":
    unittest.main()
