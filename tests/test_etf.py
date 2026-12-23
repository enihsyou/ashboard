from datetime import date, datetime, timedelta
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from eltdx.models.kline import KlineBar

from ashboard.cache_utils import SingleFlightCache
from ashboard.calendar import SHANGHAI
from ashboard.intraday import series_delta
from ashboard.sources import etf
from ashboard.sources.etf import summarize


def bar(day: date, minute: int, amount: float) -> KlineBar:
    clock = minute + (571 if minute < 120 else 661)
    if clock == 690:
        clock = 780
    stamp = datetime(
        day.year, day.month, day.day, clock // 60, clock % 60, tzinfo=SHANGHAI
    )
    return KlineBar(
        stamp, 1, 1, 1, 1, 1000, 1000, 1000, 1000, 1000, 0, 0, 0, 2, amount, 0, 0, 0, 0
    )


class EtfTests(TestCase):
    def test_completed_only_alias_and_refresh(self):
        now = datetime(2026, 12, 14, 11, 30, 5, tzinfo=SHANGHAI)
        day = now.date()
        rows = [bar(day, i, i) for i in range(121)]
        morning = summarize(rows, day, now, symbol="sh510300")
        self.assertEqual(len(morning.points), 120)
        self.assertEqual(morning.points[-1].index, 119)
        self.assertEqual(morning.means, [])
        updated = summarize(
            [bar(day, 119, 999), bar(day, 120, 33)],
            day,
            now.replace(hour=13, minute=1),
            morning,
            symbol="sh510300",
        )
        self.assertEqual(len(updated.points), 121)
        self.assertEqual(updated.points[119].amount, 999)
        self.assertEqual(updated.points[120].amount, 33)

    def test_etf_requests_share_catalog_and_refresh_only_the_tail(self):
        now = datetime(2026, 12, 14, 9, 31, tzinfo=SHANGHAI)
        day = now.date()
        symbol = "sh510300"
        with (
            patch.object(etf, "_catalog", SingleFlightCache(1)),
            patch.object(etf, "_cache", SingleFlightCache(2)),
            patch.object(etf, "datetime", wraps=datetime) as clock,
            patch("ashboard.cache_utils.monotonic", return_value=0) as elapsed,
            patch.object(etf.market_pools.mac, "borrow") as mac,
            patch.object(etf.market_pools.tdx, "borrow") as tdx,
        ):
            clock.now.return_value = now
            names = mac.return_value.__enter__.return_value.get_stock_quotes_list
            names.return_value = [
                SimpleNamespace(market=1, code="510300", name="沪深300")
            ]
            bars = tdx.return_value.__enter__.return_value.bars.get
            bars.return_value = {symbol: SimpleNamespace(bars=[bar(day, 0, 10)])}
            first = etf.etf_days(day, [symbol, symbol, "sz159999"], False)
            self.assertEqual(list(first), [symbol])
            self.assertEqual(first[symbol].points[0].amount, 10)
            pages = bars.call_count
            self.assertGreater(pages, 1)
            self.assertIs(etf.etf_days(day, [symbol], False)[symbol], first[symbol])
            self.assertEqual(bars.call_count, pages)
            elapsed.return_value = 60
            clock.now.return_value = now.replace(minute=32)
            bars.return_value = {
                symbol: SimpleNamespace(bars=[bar(day, 0, 20), bar(day, 1, 30)])
            }
            revised = etf.etf_days(day, [symbol], False)[symbol]
            self.assertEqual([p.amount for p in revised.points], [20, 30])
            self.assertEqual(first[symbol].points[0].amount, 10)
            self.assertEqual(bars.call_args.kwargs["count"], 3)
            self.assertEqual(bars.call_count, pages + 1)
            names.assert_called_once()
            with patch.object(etf, "historical_offset", return_value=0) as offset:
                reviewed = etf.etf_days(day, [symbol], True)[symbol]
            offset.assert_called_once()
            self.assertEqual(reviewed.points, revised.points)
            self.assertIs(etf.etf_days(day, [symbol], False)[symbol], revised)

    def test_complete_history_only(self):
        now = datetime(2026, 12, 14, 15, 0, tzinfo=SHANGHAI)
        day = now.date()
        rows = [
            bar(day - timedelta(days=n), i, n + i)
            for n in range(1, 23)
            for i in range(240)
        ]
        rows.pop(0)
        data = summarize(rows, day, now, symbol="sh510300")
        self.assertEqual(len(data.means), 240)
        self.assertEqual(data.means[0], 11.5)
        self.assertEqual(data.means[-1], 250.5)
        self.assertEqual(data.points, [])

    def test_series_delta_checks_retained_minutes_and_means_without_mutating_cache(
        self,
    ):
        now = datetime(2026, 12, 14, 10, 0, tzinfo=SHANGHAI)
        day = now.date()
        cached = summarize(
            [bar(day, 0, 1), bar(day, 1, 2)], day, now, symbol="sh510300"
        )
        cached.means = [1.0] * 240
        first = series_delta(cached, None)
        self.assertIsNone(cached.cursor)
        updated = summarize(
            [bar(day, 1, 3), bar(day, 2, 4)], day, now, cached, symbol="sh510300"
        )
        delta = series_delta(updated, first.cursor)
        self.assertEqual(delta.replace_from, 1)
        self.assertEqual(delta.means, [])
        self.assertEqual([p.amount for p in delta.points], [3, 4])
        self.assertEqual(len(updated.means), 240)
        self.assertEqual(len(updated.points), 3)
        self.assertIsNone(
            series_delta(
                updated.model_copy(update={"symbol": "sh510050"}), first.cursor
            ).replace_from
        )
        updated.means = [2.0] * 240
        revised = series_delta(updated, first.cursor)
        self.assertIsNone(revised.replace_from)
        self.assertEqual(revised.means, updated.means)
        updated.points[0].amount = 5
        self.assertIsNone(series_delta(updated, revised.cursor).replace_from)
