import asyncio
import json
import unittest
from datetime import datetime, timedelta
from io import StringIO
from types import SimpleNamespace
from typing import cast
from unittest.mock import patch
from zoneinfo import ZoneInfo

from eltdx import MacClient, TdxClient
from eltdx.mac.models import MacQuoteField
from pydantic import MISSING

from ashboard.models import Anomalies, Feed, MarketUpdate, PricePoint, Quote
from ashboard.service import MarketService, apply_update
from ashboard.sources.eltdx import EltdxSource
from ashboard.sources.minute_bars import MinuteBars
from ashboard.sources.niuguwang import read_funding
from ashboard.sources.quotes import domestic_charts, rank_quotes
from ashboard.sources.totals import market_feed, percent_distribution

SHANGHAI = ZoneInfo("Asia/Shanghai")
NOW = datetime(2026, 12, 11, 10, 15, tzinfo=SHANGHAI)


class MarketFeedTests(unittest.TestCase):
    def test_missing_market_history_sets_dependent_feed_statuses(self):
        for bars, status in ((None, "unavailable"), ([], "closed")):
            with self.subTest(bars=bars):
                source = EltdxSource()
                source._mainland["market history"] = cast(TdxClient, object())
                with patch.object(source._minute_bars, "read", return_value=bars):
                    source._market_history()
                    anomalies = source._anomalies()
                    funding = source._funding()
                assert anomalies is not None and anomalies.anomalies is not MISSING
                assert funding is not None and funding.funding is not MISSING
                self.assertEqual(anomalies.anomalies.feed.status, status)
                self.assertEqual(funding.funding.feed.status, status)

    def test_failed_history_refresh_preserves_session_for_dependent_feeds(self):
        source = EltdxSource()
        source._mainland["market history"] = cast(TdxClient, object())
        source._mainland["anomalies"] = cast(TdxClient, object())
        source._mac["anomalies"] = cast(MacClient, object())
        bar = SimpleNamespace(time=NOW, up_count=1, down_count=2, amount=100.0)
        with (
            patch.object(source._minute_bars, "read", side_effect=[[bar], None]),
            patch.object(source.events, "read", return_value=Anomalies()) as events,
            patch("ashboard.sources.eltdx.read_funding", return_value=None) as funding,
            patch("ashboard.sources.eltdx.datetime", wraps=datetime) as clock,
        ):
            clock.now.return_value = NOW
            source._market_history()
            source._market_history()
            source._anomalies()
            source._funding()
        self.assertEqual(events.call_args.args[1], NOW.date())
        self.assertEqual(funding.call_args.args[0], NOW.date())

    def test_market_feed_uses_observation_timestamp(self):
        fresh = NOW - timedelta(minutes=1)
        stale = NOW - timedelta(minutes=5)
        for now, observed, status in (
            (NOW, fresh, "live"),
            (NOW, stale, "delayed"),
            (NOW, None, "partial"),
            (NOW, stale - timedelta(days=1), "delayed"),
            (NOW.replace(hour=12), stale, "closed"),
        ):
            with self.subTest(now=now, observed=observed):
                feed = market_feed(now, observed)
                self.assertEqual(feed.status, status)
                self.assertEqual(feed.as_of, observed)

    def test_distribution_statistics_include_flat_and_overflow_quotes(self):
        quotes = [
            MacQuoteField(
                1,
                f"{600000 + index}",
                "",
                {"pre_close": 100, "close": close, "vol": vol},
            )
            for index, (close, vol) in enumerate(
                [(85, 1), (100, 1), (100.5, 1), (125.5, 1), (150, 0)]
            )
        ]
        result = percent_distribution(quotes, Feed())
        self.assertEqual(sum(bucket.count for bucket in result.bins), 4)
        assert result.stats is not None
        self.assertEqual(result.stats.mean_pct, 2.75)
        self.assertEqual(result.stats.median_pct, 0.25)
        self.assertIsNone(percent_distribution(quotes[-1:], Feed()).stats)

    def test_funding_uses_its_latest_point(self):
        stale = NOW - timedelta(minutes=5)
        payload = {
            "data": {
                "todaylines": {
                    "lines": [
                        {"time": stale.strftime("%Y%m%d%H%M%S"), "netinflow": "100"}
                    ]
                }
            }
        }
        with patch(
            "ashboard.sources.niuguwang.urlopen",
            return_value=StringIO(json.dumps(payload)),
        ):
            funding = read_funding(NOW.date(), NOW)
        assert funding is not None
        assert funding.current is not None
        self.assertEqual(funding.current.main_net, 100)
        self.assertEqual(funding.points[-1].main_net, 100)
        self.assertEqual(funding.feed.as_of, stale)
        self.assertEqual(funding.feed.status, "delayed")

    def test_rank_requires_speed_but_not_free_float(self):
        rows = [
            MacQuoteField(1, "600000", "浦发银行", {"speed_pct": 1.5}),
            MacQuoteField(1, "600001", "缺少涨速"),
        ]
        client = SimpleNamespace(minutes=SimpleNamespace(today=lambda _symbol: None))
        ranked = rank_quotes(
            cast(TdxClient, client), rows, {}, NOW, market_feed(NOW), rising=True
        )
        self.assertEqual([(q.symbol, q.speed_pct) for q in ranked], [("sh600000", 1.5)])
        self.assertIsNone(ranked[0].actual_turnover_pct)

    def test_quote_and_chart_clocks_are_independent(self):
        stale = NOW - timedelta(minutes=5)
        bar = SimpleNamespace(time=stale, close=3000.0, amount=100.0)
        first = SimpleNamespace(
            time=NOW.replace(hour=9, minute=31), open=2990.0, close=2995.0, amount=10.0
        )
        minute_bars = SimpleNamespace(read=lambda *_args, **_kwargs: [first, bar])
        row = SimpleNamespace(
            full_code="sh000001", last_price=3100.0, pre_close_price=3000.0
        )
        client = SimpleNamespace(
            quotes=SimpleNamespace(get_snapshots=lambda *_args, **_kwargs: [row]),
            minutes=SimpleNamespace(today=lambda _symbol: None),
        )
        mac = SimpleNamespace(get_tick_chart=lambda *_args, **_kwargs: None)
        source = EltdxSource()
        source._session = (stale, None)
        source._mainland["index quotes"] = cast(TdxClient, client)
        with (
            patch("ashboard.sources.eltdx.datetime", wraps=datetime) as clock,
        ):
            clock.now.return_value = NOW
            quotes = source._index_quotes()
        charts = domestic_charts(
            cast(TdxClient, client),
            cast(MacClient, mac),
            NOW,
            cast(MinuteBars, minute_bars),
        )
        snapshot = MarketService(source, "test").snapshot
        snapshot = apply_update(snapshot, MarketUpdate(index_charts=charts), ())
        assert quotes is not None
        quote = apply_update(snapshot, quotes, ()).indexes[0]
        self.assertEqual(quote.points[0].opening_price, 2990.0)
        self.assertNotIn("opening_price", quote.points[1].model_dump())
        self.assertEqual(quote.price, 3100)
        self.assertEqual(quote.feed.status, "partial")
        self.assertIsNone(quote.feed.as_of)
        assert quote.chart_feed is not None
        self.assertEqual(quote.chart_feed.status, "delayed")
        self.assertEqual(quote.chart_feed.as_of, stale)


class ChartReplayTests(unittest.IsolatedAsyncioTestCase):
    async def test_failure_preserves_chart_for_a_lagging_subscriber(self):
        source = EltdxSource()
        service = MarketService(source, "test")
        original = service.snapshot
        stop = asyncio.Event()
        chart = Quote(
            symbol="sh000001",
            name="上证",
            market="沪",
            currency="CNY",
            points=[PricePoint(time="10:15", price=3000)],
            chart_state="ready",
            chart_feed=Feed(status="live", as_of=NOW),
        )
        failed = Quote(
            symbol=chart.symbol,
            name=chart.name,
            market=chart.market,
            currency=chart.currency,
            chart_state="failed",
        )
        updates = iter(
            [MarketUpdate(index_charts=[chart]), MarketUpdate(index_charts=[failed])]
        )

        def read():
            update = next(updates)
            if update.index_charts == [failed]:
                stop.set()
            return update

        with patch("ashboard.service.market_schedule", return_value=(True, 3600)):
            await asyncio.wait_for(
                service._collect(stop, "index charts", 0.01, read), timeout=2
            )
        revision, replay = await service.after(0)
        self.assertEqual(revision, 2)
        self.assertEqual(apply_update(original, replay, ()), service.snapshot)
        self.assertEqual(service.snapshot.indexes[0], chart)


if __name__ == "__main__":
    unittest.main()
