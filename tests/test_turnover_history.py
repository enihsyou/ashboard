import tempfile
import unittest
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import cast
from unittest.mock import patch
from zoneinfo import ZoneInfo

from eltdx import TdxClient
from eltdx.models.kline import KlineBar

from ashboard.calendar import minute_bar_count
from ashboard.history import DaySeriesLog
from ashboard.sources.eltdx import EltdxSource
from ashboard.sources.minute_bars import MinuteBars, normalized_bars
from ashboard.sources.totals import MARKET_INDEXES
from tests.metric_samples import expect_lookups, expect_upstream


@dataclass
class Minute:
    time: datetime
    amount: float
    up_count: int = 0
    down_count: int = 0


class BarsClient:
    def __init__(self, bars):
        self.bars = self
        self.rows = bars
        self.calls = []
        self.closed = False

    def close(self):
        self.closed = True

    def get(self, symbol, *, period, count, kind=None):
        self.calls.append((symbol, count))
        if isinstance(symbol, list):
            return {
                key: SimpleNamespace(
                    bars=self.rows
                    if key == MARKET_INDEXES[0]
                    else [Minute(row.time, 1) for row in self.rows]
                )
                for key in symbol
            }
        return SimpleNamespace(bars=self.rows[-count:])


class TurnoverHistoryTests(unittest.TestCase):
    def test_duplicate_lunch_close_is_revised_once_before_aggregation(self):
        end = datetime(2026, 12, 14, 11, 30, tzinfo=ZoneInfo("Asia/Shanghai"))
        bars = [
            Minute(end, 10),
            Minute(end.replace(hour=12), 50),
            Minute(end.replace(hour=13, minute=0), 20),
            Minute(end.replace(hour=13, minute=1), 30),
        ]
        normalized = normalized_bars(cast(list[KlineBar], bars))
        self.assertEqual(
            [(b.time, b.amount) for b in normalized],
            [(end, 20), (end.replace(hour=13, minute=1), 30)],
        )
        self.assertEqual(bars[2].time.hour, 13)

    def test_previous_session_is_loaded_separately_and_cached(self):
        today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
        earlier = today - timedelta(days=1)
        old = today - timedelta(days=2)

        def bar(day, minute, amount):
            return Minute(
                time=datetime.combine(
                    day, datetime.min.time(), ZoneInfo("Asia/Shanghai")
                )
                + timedelta(hours=9, minutes=minute),
                amount=amount,
            )

        client = BarsClient(
            [
                bar(old, 31, 9),
                *(
                    bar(earlier, 31 + i + (90 if i >= 120 else 0), 10)
                    for i in range(240)
                ),
                bar(today, 31, 40),
            ]
        )
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        source = EltdxSource(archive=DaySeriesLog(directory))
        with patch.object(TdxClient, "from_hosts", return_value=client):
            points = source.queries.read_turnover(earlier)
        assert points is not None
        self.assertTrue(client.closed)
        self.assertEqual(points[-1].total, 2880)
        self.assertEqual(
            [(p.time, p.total) for p in points[:2]], [("09:31", 12), ("09:32", 24)]
        )
        self.assertEqual(source.queries.read_turnover(earlier), points)
        self.assertEqual(client.calls, [(list(MARKET_INDEXES), 500)])
        restarted = EltdxSource(archive=DaySeriesLog(directory))
        with patch.object(TdxClient, "from_hosts", side_effect=AssertionError):
            self.assertEqual(restarted.queries.read_turnover(earlier), points)

    def test_daily_turnover_rejects_a_truncated_or_missing_day(self):
        stamp = datetime(2026, 12, 11, 9, 31, tzinfo=ZoneInfo("Asia/Shanghai"))
        client = BarsClient([Minute(stamp, 10)])
        source = EltdxSource()
        with patch.object(TdxClient, "from_hosts", return_value=client):
            self.assertIsNone(source.queries.read_turnover(stamp.date()))
            self.assertIsNone(
                source.queries.read_turnover(stamp.date() - timedelta(days=1))
            )
        self.assertIsNone(source.queries.archive.turnover(stamp.date()))

    def test_minute_cache_refreshes_tail_and_retains_earlier_bars(self):
        now = datetime(2026, 12, 14, 10, tzinfo=ZoneInfo("Asia/Shanghai"))
        clock = self.enterContext(
            patch("ashboard.sources.minute_bars.datetime", wraps=datetime)
        )
        clock.now.return_value = now
        first = SimpleNamespace(time=now - timedelta(minutes=3), close=1)
        last = SimpleNamespace(time=now - timedelta(minutes=1), close=2)
        client = BarsClient([first, last])
        cache = MinuteBars()
        cache.read(cast(TdxClient, client), "sh000001", count=240)
        replacement = SimpleNamespace(time=last.time, close=3)
        client.rows = [first, replacement, SimpleNamespace(time=now, close=4)]
        result = cache.read(cast(TdxClient, client), "sh000001", count=240)
        self.assertEqual([bar.close for bar in result], [1, 3, 4])
        self.assertEqual(client.calls, [("sh000001", 240), ("sh000001", 3)])
        client.rows = []
        self.assertIs(
            cache.read(cast(TdxClient, client), "sh000001", count=240), result
        )

    def test_gap_counts_exclude_recess_and_request_full_window_on_rollover(self):
        zone = ZoneInfo("Asia/Shanghai")
        last = datetime(2026, 12, 11, 11, 30, tzinfo=zone)
        self.assertEqual(
            minute_bar_count(last, last.replace(hour=13, minute=3), 240), 5
        )
        self.assertEqual(minute_bar_count(last, last + timedelta(days=3), 240), 240)


class AnomalyChartCacheTests(unittest.IsolatedAsyncioTestCase):
    async def test_cached_curve_preserves_values_without_retaining_point_models(self):
        stamp = datetime(2026, 12, 15, 9, 31, tzinfo=ZoneInfo("Asia/Shanghai"))
        bar = SimpleNamespace(
            time=stamp,
            open=10.01,
            high=10.12,
            low=9.99,
            close=10.09,
            amount=987654321.1234567,
        )
        entry = EltdxSource().queries.series.get("sh600519")
        with patch.object(
            entry, "_read_bars", return_value=SimpleNamespace(bars=[bar])
        ) as read:
            first = await entry.minutes(stamp.date())
            cached = await entry.minutes(stamp.date())
            read.assert_called_once()
        assert first and cached
        self.assertEqual(cached, first)
        self.assertIsNone(cached[0].amount)
        self.assertEqual(cached[1].amount, bar.amount)
        self.assertIsNot(cached[1], first[1])

    async def test_anomaly_chart_filters_sessions_and_overwrites_cached_tail(self):
        expect_upstream(self, "tdx", "stock_minutes", success=3)
        expect_lookups(self, "stock_minutes", load=2, memory=1, refresh=1)
        stamp = datetime(2026, 12, 15, 9, 31, tzinfo=ZoneInfo("Asia/Shanghai"))
        clock = self.enterContext(
            patch("ashboard.sources.instrument_series.datetime", wraps=datetime)
        )
        clock.now.return_value = stamp + timedelta(minutes=1)
        client = BarsClient(
            [
                SimpleNamespace(
                    time=stamp - timedelta(days=1),
                    open=89,
                    high=90,
                    low=89,
                    close=90,
                    amount=500,
                ),
                SimpleNamespace(
                    time=stamp, open=0.9, high=1, low=0.9, close=1, amount=500
                ),
                SimpleNamespace(
                    time=stamp + timedelta(minutes=1),
                    high=3,
                    low=2,
                    close=2,
                    amount=500,
                ),
            ]
        )
        source = EltdxSource()
        self.enterContext(patch.object(TdxClient, "from_hosts", return_value=client))
        with patch(
            "ashboard.sources.instrument_series.monotonic", return_value=0
        ) as elapsed:
            first = await source.queries.series.get("sh600519").minutes(stamp.date())
            assert first is not None
            self.assertEqual([point.price for point in first], [0.9, 1, 2])
            self.assertEqual(client.calls, [("sh600519", 240)])
            client.rows[-1] = SimpleNamespace(
                time=stamp + timedelta(minutes=1), high=3, low=2, close=3, amount=500
            )
            elapsed.return_value = 2.999
            self.assertEqual(
                await source.queries.series.get("sh600519").minutes(stamp.date()), first
            )
            self.assertEqual(len(client.calls), 1)
            elapsed.return_value = 3
            refreshed = await source.queries.series.get("sh600519").minutes(
                stamp.date()
            )
            assert refreshed is not None
            self.assertEqual([point.price for point in refreshed], [0.9, 1, 3])
            self.assertEqual(refreshed[0].time, "09:30")
            self.assertEqual([point.price for point in first], [0.9, 1, 2])
            self.assertEqual(len(client.calls), 2)

        prior = await source.queries.series.get("sh600519").minutes(
            stamp.date() - timedelta(days=1)
        )
        assert prior is not None
        self.assertEqual([point.price for point in prior], [89, 90])


if __name__ == "__main__":
    unittest.main()
