import asyncio
import unittest
from datetime import datetime
from unittest.mock import patch

from ashboard.calendar import SHANGHAI
from ashboard.models import Feed, IndexRead, PricePoint
from ashboard.scheduler import Collector
from ashboard.service import MarketService
from ashboard.sources.eltdx import EltdxSource


class NikkeiRetryTests(unittest.IsolatedAsyncioTestCase):
    async def test_apac_deltas_keep_other_markets_and_coalesce_by_symbol(self):
        source = EltdxSource()
        service = MarketService(source, "test")
        japan = IndexRead(
            symbol="N225",
            name="日经",
            market="JP",
            currency="JPY",
            price=100,
            chart_state="ready",
        )
        korea = IndexRead(
            symbol="KS11",
            name="韩国",
            market="KR",
            currency="KRW",
            price=200,
            chart_state="ready",
        )
        revised = japan.model_copy(update={"price": 101})
        with patch(
            "ashboard.sources.eltdx.read_apac_quote",
            side_effect=[korea, japan, japan.model_copy(deep=True), revised],
        ):
            for quote in (korea, japan, japan, revised):
                update = source._apac(quote.symbol)
                self.assertEqual(update.charts, [quote])
                await service._publish(update)
        self.assertEqual(service.revision, 3)
        self.assertEqual(
            {k: q.price for k, q in service.snapshot.quotes.items()},
            {"N225": 101, "KS11": 200},
        )
        _, recent = await service.after(1)
        self.assertEqual(list(recent.get("quotes", {})), ["N225"])
        _, delayed = await service.after(0)

        self.assertCountEqual(delayed.get("quotes", {}), ["N225", "KS11"])

    def test_both_sources_fail_after_live_quote(self):
        source = EltdxSource()
        read = source.collectors()["N225"].read
        data = {
            "preClose": 100,
            "decimal": 2,
            "trends": ["2026-12-14 08:35,100,101,0,0,0,0,0"],
        }
        with (
            patch("ashboard.sources.overseas.datetime", wraps=datetime) as clock,
            patch(
                "ashboard.http.get_json",
                side_effect=[{"rc": 0, "data": data}, {"rc": 102}, {"rc": 102}],
            ),
            patch("ashboard.sources.overseas.get_json", side_effect=TimeoutError()),
        ):
            clock.now.return_value = datetime(2026, 12, 14, 8, 35, tzinfo=SHANGHAI)
            first = read()
            with self.assertLogs("ashboard.sources.overseas"):
                second = read()
        assert first and isinstance(first.charts, list)
        assert second and isinstance(second.charts, list)
        original, cached = first.charts[0], second.charts[0]
        self.assertEqual(original.feed.state, "live")
        self.assertEqual(cached.feed.state, "delayed")
        self.assertEqual(cached.feed.scope, "东方财富")
        self.assertEqual(cached.points, original.points)
        self.assertEqual(cached.price, 101)

    async def test_closed_failure_retries_with_a_cached_ready_quote(self):
        stop = asyncio.Event()
        original = IndexRead(
            symbol="N225",
            name="日经",
            market="JP",
            currency="JPY",
            price=41000,
            points=[PricePoint(time="14:30", price=41000)],
            feed=Feed(state="closed"),
            chart_state="ready",
        )
        failed = IndexRead(
            symbol="N225",
            name="日经",
            market="JP",
            currency="JPY",
            chart_state="failed",
        )
        final = original.model_copy(update={"price": 42000})
        source = EltdxSource()
        service = MarketService(source, "test")
        read = source.collectors()["N225"].read
        responses = iter([original, failed, final])

        def upstream(_symbol):
            quote = next(responses)
            if quote is final:
                stop.set()
            return quote

        with (
            patch(
                "ashboard.sources.eltdx.read_apac_quote", side_effect=upstream
            ) as fetch,
            patch("ashboard.scheduler.market_schedule", return_value=(False, 3600)),
        ):
            read()  # Populate the cache before the closed-session refresh fails.
            task = asyncio.create_task(
                service.scheduler._collect(stop, "N225", Collector(0.01, read))
            )
            try:
                _, update = await asyncio.wait_for(service.after(0), timeout=2)
                self.assertEqual(update.get("quotes", {})["N225"].price, original.price)
                await asyncio.wait_for(task, timeout=2)
            finally:
                stop.set()
                await task
        self.assertEqual(fetch.call_count, 3)
        self.assertEqual(service.snapshot.quotes["N225"].price, final.price)

    async def test_closed_failure_has_bounded_retries(self):
        source = EltdxSource()
        service = MarketService(source, "test")
        read = source.collectors()["N225"].read
        stop = asyncio.Event()
        with (
            patch(
                "ashboard.sources.eltdx.read_apac_quote",
                return_value=IndexRead(
                    symbol="N225",
                    name="日经",
                    market="JP",
                    currency="JPY",
                    chart_state="failed",
                ),
            ) as fetch,
            patch("ashboard.scheduler.market_schedule", return_value=(False, 3600)),
        ):
            task = asyncio.create_task(
                service.scheduler._collect(stop, "N225", Collector(0.01, read))
            )
            await asyncio.sleep(0.45)
            stop.set()
            await task
        self.assertEqual(fetch.call_count, 4)


class ApacEmptyFallbackTests(unittest.TestCase):
    def test_empty_fallback_keeps_cached_quote(self):
        cached = IndexRead(
            symbol="TWII",
            name="台湾加权",
            market="TW",
            currency="TWD",
            price=36814.39,
            points=[PricePoint(time="13:30", price=36814.39)],
            feed=Feed(state="live", scope="东方财富"),
            chart_state="ready",
        )
        empty = IndexRead(
            symbol="TWII",
            name="台湾加权",
            market="TW",
            currency="TWD",
            chart_state="ready",
        )
        source = EltdxSource()
        source.session.apac_quotes["TWII"] = cached
        with patch("ashboard.sources.eltdx.read_apac_quote", return_value=empty):
            update = source._apac("TWII")
        apac = update.charts
        assert isinstance(apac, list)
        self.assertEqual(apac[0].price, 36814.39)
        self.assertEqual(apac[0].points[0].time, "13:30")
        self.assertEqual(apac[0].feed.state, "delayed")
        self.assertFalse(update.failed)


if __name__ == "__main__":
    unittest.main()
