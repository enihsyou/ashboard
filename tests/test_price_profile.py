import asyncio
import unittest
from datetime import date, datetime
from unittest.mock import patch

from eltdx import TdxClient
from eltdx.models.trade import TradePage, TradeTick
from fastapi import HTTPException, Response

from ashboard.api.stocks import price_profile
from ashboard.calendar import SHANGHAI
from ashboard.models import StockCandle
from ashboard.sources.price_profile import PriceProfiles, aggregate

symbol = "sh600050"
day = date(2026, 12, 25)


def tick(minutes: int, volume: int = 1, price: int = 4200, status: int = 0):
    return TradeTick(
        index=0,
        absolute_index=0,
        time_minutes=minutes,
        time_label=str(minutes),
        trade_datetime=None,
        price=price / 1000,
        price_milli=price,
        volume=volume,
        order_count=0,
        status_raw=status,
        side="",
        price_delta_raw=0,
        price_acc_raw=0,
        event_kind="auction_snapshot" if status == 8 else "trade",
    )


def page(*ticks: TradeTick, stamp: date = day):
    return TradePage("sh", 1, "600050", 0, len(ticks), ticks, stamp)


def bar(d: int, lots: float = 1):
    return StockCandle(
        date=day.replace(day=d),
        open=4.2,
        high=4.2,
        low=4.2,
        close=4.2,
        volume_lots=lots,
        amount=420,
    )


class PriceProfileTests(unittest.IsolatedAsyncioTestCase):
    def test_actual_trades_and_boundaries(self):
        trades = page(
            tick(564, 1000, status=8),
            tick(565, 2),
            tick(570),
            tick(574),
            tick(575, price=4210),
            tick(689),
            tick(690),
            tick(780),
            tick(896),
            tick(900, 7),
            tick(905, 50, status=5),
            tick(580, 0),
        )
        row = aggregate((symbol, day, 4.2, 16.4), trades)
        self.assertEqual(row.state, "ready")
        self.assertEqual(
            row.cells, {420: {0: 2, 1: 2, 24: 2, 25: 1, 48: 1, 49: 7}, 421: {2: 1}}
        )

    def test_reject_whole_day_on_mismatch(self):
        key = (symbol, day, 4.2, 2.0)
        for trades in (None, page()):
            self.assertEqual(aggregate(key, trades).state, "missing")
        with self.assertLogs("ashboard.sources.price_profile", level="WARNING"):
            for trades in (
                page(tick(570)),
                page(tick(750, 2)),
                page(tick(570, 2, 4201)),
                page(tick(570, 2), stamp=day.replace(day=24)),
            ):
                row = aggregate(key, trades)
                self.assertEqual(row.state, "mismatch")
                self.assertFalse(row.cells)

    async def test_market_window_reuses_complete_days_and_retries_partial(self):
        profiles = PriceProfiles()
        index = [bar(i) for i in range(21, 26)]
        history = [bar(22), bar(24, 0), bar(25)]
        now = datetime(2026, 12, 25, 14, 59, tzinfo=SHANGHAI)
        with patch.object(TdxClient, "from_hosts") as connect:
            read = connect.return_value.trades.all_history
            read.side_effect = [
                page(tick(570), stamp=bar(22).date),
                page(),
                page(tick(900)),
            ]
            rows = await profiles.read(symbol, history, index, now, 5)
            self.assertEqual([r.state for r in rows], ["ready", "no_bar", "inactive"])
            now = now.replace(hour=15, minute=0)
            rows = await profiles.read(symbol, history, index, now, 5)
            self.assertEqual(rows[-1].state, "missing")
            first, second = await asyncio.gather(
                *(profiles.read(symbol, history, index, now, 5) for _ in range(2))
            )
            self.assertEqual(first, second)
            self.assertEqual(first[-1].cells, {420: {49: 1}})
            self.assertEqual(read.call_count, 3)

    async def test_only_mainland_stocks(self):
        for code in ("sh510300", "sh000001", "invalid"):
            with self.assertRaises(HTTPException) as error:
                await price_profile(code, Response())
            self.assertEqual(error.exception.status_code, 404)
