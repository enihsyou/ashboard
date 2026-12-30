import asyncio
import gzip
import json
import unittest
from datetime import date, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from eltdx import TdxClient
from eltdx.models.trade import TradePage, TradeTick
from fastapi import HTTPException

from ashboard.api.profile_response import profile_response
from ashboard.api.securities import price_profile
from ashboard.calendar import SHANGHAI
from ashboard.metrics import registry
from ashboard.models import PriceDay, VolumeCandle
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
    return VolumeCandle(
        date=day.replace(day=d),
        open=4.2,
        high=4.2,
        low=4.2,
        close=4.2,
        volume_lots=lots,
        amount=420,
    )


class PriceProfileTests(unittest.IsolatedAsyncioTestCase):
    def test_keeps_individual_prints_in_same_cell(self):
        trades = page(
            tick(565, 5000, 5000),
            tick(570, 1999, 5000),
            tick(571, 1999, 5000),
            tick(572, 2000, 5000),
            tick(574, 3000, 5000),
            tick(780, 2500, 4000),
            tick(900, 5000, 5000),
        )
        row = aggregate((symbol, day, 5, 21498), trades)
        self.assertEqual(row.state, "ready")
        self.assertEqual(
            row.cells[500], {0: [5000], 1: [1999, 1999, 2000, 3000], 49: [5000]}
        )
        self.assertEqual(row.cells[400], {25: [2500]})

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
            row.cells,
            {
                420: {0: [2], 1: [1, 1], 24: [1, 1], 25: [1], 48: [1], 49: [7]},
                421: {2: [1]},
            },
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
            self.assertEqual(first[-1].cells, {420: {49: [1]}})
            self.assertEqual(read.call_count, 3)

    async def test_restart_reads_only_missing_or_damaged_days_from_upstream(self):
        now = datetime(2026, 12, 25, 15, 10, tzinfo=SHANGHAI)
        history = [bar(23), bar(24), bar(25)]
        with (
            TemporaryDirectory() as folder,
            patch.object(TdxClient, "from_hosts") as connect,
        ):
            directory = Path(folder)
            read = connect.return_value.trades.all_history
            read.side_effect = lambda _, stamp: page(tick(570, 1), stamp=stamp)

            async def restart(days: int):
                return await PriceProfiles(directory).read(
                    symbol, history, history, now, days
                )

            last = await restart(1)
            path = directory / symbol / "2026-12-25.json.gz"
            self.assertTrue(path.is_file())
            connect.reset_mock()
            self.assertEqual(await restart(1), last)
            connect.assert_not_called()
            all_days = await restart(3)
            self.assertCountEqual(
                [call.args[1] for call in read.call_args_list],
                [bar(23).date, bar(24).date],
            )
            self.assertEqual(all_days[-1:], last)
            read.reset_mock()
            path.write_bytes(path.read_bytes()[:-4])
            with self.assertLogs("ashboard.cache_utils", level="WARNING"):
                self.assertEqual(await restart(3), all_days)
            read.assert_called_once_with(symbol, day)
            connect.reset_mock()
            self.assertEqual(await restart(3), all_days)
            connect.assert_not_called()

    async def test_metrics_count_days_by_cache_tier_and_only_time_upstream_reads(self):
        now = datetime(2026, 12, 25, 15, 10, tzinfo=SHANGHAI)
        history = [bar(23), bar(24), bar(25)]

        def counts():
            def sample(name: str, **labels: str):
                return registry.get_sample_value("ashboard_" + name, labels) or 0

            counts = {}
            for result in ("memory", "disk", "load"):
                counts[result] = sample(
                    "cache_lookups_total", cache="price_profile", result=result
                )
            for result in ("success", "error"):
                counts[result] = sample(
                    "upstream_requests_total",
                    source="tdx_trades",
                    op="price_profile",
                    result=result,
                )
            counts["timed"] = sample(
                "upstream_request_duration_seconds_count",
                source="tdx_trades",
                op="price_profile",
            )
            return counts

        def available(_, stamp):
            return page(tick(570), stamp=stamp)

        with (
            TemporaryDirectory() as folder,
            patch.object(TdxClient, "from_hosts") as connect,
            patch("ashboard.metrics.enabled", True),
        ):
            directory = Path(folder)
            read = connect.return_value.trades.all_history
            read.side_effect = available
            await PriceProfiles(directory).read(symbol, history, history, now, 2)
            profiles = PriceProfiles(directory)
            await profiles.read(symbol, history, history, now, 1)
            before = counts()
            read.side_effect = TimeoutError()
            with self.assertLogs("ashboard.sources.clients", level="WARNING"):
                await profiles.read(symbol, history, history, now, 3)
            read.side_effect = available
            await profiles.read(symbol, history, history, now, 3)
            self.assertEqual(
                {key: value - before[key] for key, value in counts().items()},
                {
                    "memory": 3,
                    "disk": 1,
                    "load": 2,
                    "success": 1,
                    "error": 1,
                    "timed": 2,
                },
            )

    async def test_partial_days_and_write_errors_do_not_poison_disk_cache(self):
        now = datetime(2026, 12, 25, 15, 10, tzinfo=SHANGHAI)
        history = [bar(25)]
        with (
            TemporaryDirectory() as folder,
            patch.object(TdxClient, "from_hosts") as connect,
        ):
            directory = Path(folder)
            read = connect.return_value.trades.all_history
            read.side_effect = [page(), page(tick(570, 2)), page(tick(570))]
            profiles = PriceProfiles(directory)

            async def state():
                return (await profiles.read(symbol, history, history, now, 5))[0].state

            self.assertEqual(await state(), "missing")
            with self.assertLogs("ashboard.sources.price_profile", level="WARNING"):
                self.assertEqual(await state(), "mismatch")
            self.assertEqual(list(directory.iterdir()), [])
            (directory / symbol).write_text("blocked")
            with self.assertLogs("ashboard.cache_utils", level="WARNING"):
                self.assertEqual(await state(), "ready")
            self.assertEqual(await state(), "ready")
            self.assertEqual(read.call_count, 3)

    async def test_candle_revision_refreshes_cached_trades(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        profiles = PriceProfiles(Path(folder.name))
        now = datetime(2026, 12, 25, 15, 10, tzinfo=SHANGHAI)
        revised = bar(25, 2)
        with patch.object(TdxClient, "from_hosts") as connect:
            read = connect.return_value.trades.all_history
            read.side_effect = [
                page(tick(570)),
                page(tick(570, 2)),
                page(tick(570, 2, 4210)),
            ]
            for candle in [
                bar(25),
                bar(25),
                revised,
                revised.model_copy(update={"close": 4.21}),
            ]:
                rows = await profiles.read(symbol, [candle], [candle], now, 5)
                self.assertEqual(rows[0].state, "ready")
                self.assertEqual(
                    rows[0].cells,
                    {round(candle.close * 100): {1: [candle.volume_lots]}},
                )
            self.assertEqual(read.call_count, 3)

    def test_incremental_transfer_requires_identical_suffix(self):
        rows = [
            PriceDay(date=bar(i).date, close=4.2, state="ready", cells={420: {1: [i]}})
            for i in range(1, 26)
        ]
        initial = profile_response(rows[5:], "", "gzip;q=0, br")
        self.assertNotIn("content-encoding", initial.headers)
        token = initial.headers["x-profile-version"]
        delta = profile_response(rows, token, "gzip")
        self.assertEqual(delta.headers["x-profile-base"], token)
        self.assertEqual(len(json.loads(bytes(delta.body))), 5)
        full = profile_response(rows, "", "br, gzip")
        self.assertEqual(full.headers["vary"], "Accept-Encoding")
        self.assertEqual(
            delta.headers["x-profile-version"], full.headers["x-profile-version"]
        )
        self.assertEqual(
            json.loads(gzip.decompress(bytes(full.body))),
            json.loads(bytes(delta.body)) + json.loads(bytes(initial.body)),
        )
        rows[-1].cells[420][1] = [24, 1]
        self.assertNotIn("x-profile-base", profile_response(rows, token, "").headers)
        rows[-1].cells[420][1] = [26]
        for changed in (rows, rows[:-1]):
            fresh = profile_response(changed, token, "")
            self.assertNotIn("x-profile-base", fresh.headers)
            self.assertEqual(len(json.loads(bytes(fresh.body))), len(changed))

    async def test_only_mainland_stocks(self):
        for code in ("sh510300", "sh000001", "invalid"):
            with self.assertRaises(HTTPException) as error:
                await price_profile(code)
            self.assertEqual(error.exception.status_code, 404)
