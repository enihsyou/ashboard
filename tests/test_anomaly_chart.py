import asyncio
import unittest
from datetime import datetime
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch

from eltdx import TdxClient
from fastapi import Response

from ashboard.api import charts as dashboard
from ashboard.api.charts import series
from ashboard.calendar import SHANGHAI
from ashboard.models import MarketState, MinutePricePoint
from ashboard.service import MarketService
from ashboard.sources.eltdx import EltdxSource


class AnomalyChartTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.stamp = datetime(2026, 12, 11, 9, 31, tzinfo=SHANGHAI)
        self.started = asyncio.Queue()
        self.release = Event()
        self.clients = []
        loop = asyncio.get_running_loop()
        started = self.started
        release = self.release
        bar = SimpleNamespace(
            time=self.stamp, open=11, high=13, low=10, close=12, amount=345
        )

        class Client:
            closed = False

            def __init__(self):
                self.bars = self

            def get(self, symbol, *, period, count):
                loop.call_soon_threadsafe(started.put_nowait, symbol)
                if symbol != "sh600000" and not release.wait(3):
                    raise TimeoutError("test did not release the minute bars")
                return SimpleNamespace(bars=[bar])

            def close(self):
                self.closed = True

        def connect(**_kwargs):
            client = Client()
            self.clients.append(client)
            return client

        self.enterContext(patch.object(TdxClient, "from_hosts", side_effect=connect))
        self.enterContext(patch.object(dashboard, "source", EltdxSource()))
        self.enterContext(
            patch.object(dashboard, "market", MarketService(dashboard.source, "test"))
        )
        self.enterContext(patch("ashboard.api.shared.market", dashboard.market))
        self.enterContext(
            patch.object(
                dashboard.market.engine,
                "state",
                MarketState(
                    source="test",
                    generated_at=self.stamp,
                    phase="open",
                    trade_date=self.stamp.date(),
                ),
            )
        )

    async def chart(self, symbol):
        response = Response()
        chart = (await series(symbol, self.stamp.date(), response))[symbol]
        points = chart.points
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual(
            points,
            [
                MinutePricePoint(time="09:30", price=11, high=11, low=11),
                MinutePricePoint(time="09:31", price=12, high=13, low=10, amount=345),
            ],
        )
        return points

    async def test_stock_cursor_reuses_cached_points(self):
        day = self.stamp.date()
        full = (await series("sh600000", day, Response()))["sh600000"]
        delta = (await series("sh600000", day, Response(), cursors=full.cursor or ""))[
            "sh600000"
        ]
        self.assertEqual(delta.replace_from, 1)
        self.assertEqual(delta.points, full.points[1:])
        self.assertEqual(self.started.qsize(), 1)

    async def test_distinct_fetches_run_concurrently_while_cached_chart_returns(self):
        await self.chart("sh600000")
        self.assertEqual(self.started.get_nowait(), "sh600000")
        symbols = ["sh600001", "sh600002", "sh600003", "sh600004"]
        async with asyncio.TaskGroup() as tasks:
            for symbol in symbols:
                tasks.create_task(self.chart(symbol))
            try:
                async with asyncio.timeout(1):
                    upstream = [await self.started.get() for _ in symbols]
                self.assertCountEqual(upstream, symbols)
                tasks.create_task(self.chart("sh600001"))
                await asyncio.wait_for(self.chart("sh600000"), 1)
            finally:
                self.release.set()

        self.assertTrue(self.started.empty())
        self.assertEqual(len(self.clients), 2)
        self.assertTrue(all(client.closed for client in self.clients))

    async def test_cancelling_one_request_keeps_shared_stock_fetch(self):
        async with asyncio.TaskGroup() as tasks:
            first = tasks.create_task(self.chart("sh600001"))
            try:
                self.assertEqual(
                    await asyncio.wait_for(self.started.get(), 1), "sh600001"
                )
                remaining = tasks.create_task(self.chart("sh600001"))
                first.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await first
                self.assertFalse(remaining.done())
            finally:
                self.release.set()

        self.assertTrue(self.started.empty())
        self.assertEqual(len(self.clients), 1)
        self.assertTrue(self.clients[0].closed)
        self.assertEqual(
            remaining.result(),
            [
                MinutePricePoint(time="09:30", price=11, high=11, low=11),
                MinutePricePoint(time="09:31", price=12, high=13, low=10, amount=345),
            ],
        )
