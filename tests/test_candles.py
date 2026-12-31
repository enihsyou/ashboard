import asyncio
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import call, patch

from eltdx import TdxClient
from fastapi import HTTPException, Response

from ashboard.api.securities import candles
from ashboard.calendar import SHANGHAI
from ashboard.models import VolumeCandle
from ashboard.sources.clients import MarketPools
from ashboard.sources.instrument_series import InstrumentSeriesPool
from tests.metric_samples import expect_lookups, expect_upstream


class VolumeCandleTests(unittest.IsolatedAsyncioTestCase):
    async def test_limit_keeps_latest_available_bars_and_reuses_chart(self):
        rows = [
            SimpleNamespace(
                time=datetime(2026, 12, day),
                open=1,
                high=1,
                low=1,
                close=1,
                amount=1,
                volume_lots=1,
            )
            for day in (1, 2, 11)
        ]
        with patch.object(TdxClient, "from_hosts") as connect:
            get = connect.return_value.bars.get
            get.return_value.bars = rows
            last = await candles("sh600519", Response(), limit=2)
            all_rows = await candles("sh600519", Response())
        self.assertEqual([row.date.day for row in last], [2, 11])
        self.assertEqual(len(all_rows), 3)
        get.assert_called_once()

    async def test_daily_prices_and_volume(self):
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
            client = connect.return_value
            client.bars.get.return_value.bars = (bar,)
            response = Response()
            rows = await candles("sh600000", response)
            client.bars.get.assert_called_once_with("sh600000", period="day", count=143)
            client.close.assert_called_once()
        self.assertEqual(rows[0].date, bar.time.date())
        self.assertEqual(rows[0].close, 11)
        assert isinstance(rows[0], VolumeCandle)
        self.assertEqual(rows[0].amount, 123456)
        self.assertEqual(rows[0].volume_lots, 112.23)

    async def test_shared_reads_refresh_tail_then_reload_next_day(self):
        expect_upstream(self, "tdx", "stock_candles", success=3)
        expect_lookups(self, "stock_candles", load=2, wait=1, memory=1, refresh=1)
        pool = InstrumentSeriesPool(
            MarketPools(), Path(self.enterContext(tempfile.TemporaryDirectory()))
        )
        now = datetime(2026, 12, 11, 10, tzinfo=SHANGHAI)

        def bar(days: int, price: float):
            return SimpleNamespace(
                time=now + timedelta(days=days),
                open=10,
                high=price,
                low=9,
                close=price,
                amount=100,
                volume_lots=10,
            )

        with (
            patch.object(TdxClient, "from_hosts") as connect,
            patch("ashboard.sources.instrument_series.datetime") as clock,
        ):
            clock.now.return_value = now
            entry = pool.get("sh510300")
            get = connect.return_value.bars.get
            get.return_value.bars = [bar(-2, 10), bar(-1, 11), bar(0, 12)]
            first, second = await asyncio.gather(
                entry.candles(), pool.get("sh510300").candles()
            )
            self.assertIs(first, second)
            self.assertIs(first, await entry.candles())
            clock.now.return_value = now + timedelta(seconds=30)
            get.return_value.bars = [bar(-1, 11), bar(0, 13)]
            refreshed = await entry.candles()
            assert refreshed and first
            self.assertEqual([row.close for row in refreshed], [10, 11, 13])
            self.assertEqual(first[-1].close, 12)
            clock.now.return_value = now + timedelta(days=3)
            get.return_value.bars = [bar(3, 14)]
            latest = await pool.get("sh510300").candles()
            assert latest
            self.assertEqual([row.close for row in latest], [14])
            self.assertEqual(
                get.call_args_list,
                [
                    call("sh510300", period="day", count=count)
                    for count in (143, 2, 143)
                ],
            )

    async def test_etf_daily_prices(self):
        with patch.object(TdxClient, "from_hosts") as connect:
            client = connect.return_value
            client.bars.get.return_value.bars = ()
            with self.assertRaises(HTTPException):
                await candles("sh510300", Response())
            client.bars.get.assert_called_once_with("sh510300", period="day", count=143)

    async def test_index_candles_use_index_bars(self):
        with patch.object(TdxClient, "from_hosts") as connect:
            get = connect.return_value.bars.get
            get.return_value.bars = (
                SimpleNamespace(
                    time=datetime(2026, 12, 11),
                    open=10,
                    high=12,
                    low=9,
                    close=11,
                    amount=123456,
                    volume_lots=123,
                ),
            )
            rows = await candles("sh000688", Response())
            assert isinstance(rows[0], VolumeCandle)
            self.assertEqual(rows[0].volume_lots, 123)
            self.assertEqual(rows[0].amount, 123456)
            get.assert_called_once_with(
                "sh000688", period="day", count=143, kind="index"
            )

    async def test_invalid_symbol_never_reaches_market(self):
        with patch.object(TdxClient, "from_hosts") as connect:
            with self.assertRaises(HTTPException) as error:
                await candles("bj920802", Response())
            self.assertEqual(error.exception.status_code, 404)
            connect.assert_not_called()
