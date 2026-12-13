import asyncio
import unittest
from unittest.mock import patch

from ashboard.models import Feed, PricePoint, Quote
from ashboard.service import MarketService
from ashboard.sources.eltdx import EltdxSource


class NikkeiRetryTests(unittest.IsolatedAsyncioTestCase):
    async def test_closed_failure_retries_with_a_cached_ready_quote(self):
        stop = asyncio.Event()
        original = Quote(
            symbol="N225",
            name="日经",
            market="JP",
            currency="JPY",
            price=41000,
            points=[PricePoint(time="14:30", price=41000)],
            feed=Feed(status="closed"),
            chart_state="ready",
        )
        failed = Quote(
            symbol="N225",
            name="日经",
            market="JP",
            currency="JPY",
            chart_state="failed",
        )
        final = original.model_copy(update={"price": 42000})
        source = EltdxSource()
        service = MarketService(source, "test")
        read = source.collectors()["N225"][1]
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
            patch("ashboard.service.market_schedule", return_value=(False, 3600)),
        ):
            read()  # Populate the cache before the closed-session refresh fails.
            task = asyncio.create_task(service._collect(stop, "N225", 0.01, read))
            try:
                _, update = await asyncio.wait_for(service.after(0), timeout=2)
                self.assertEqual(update.apac, [original])
                await asyncio.wait_for(task, timeout=2)
            finally:
                stop.set()
                await task
        self.assertEqual(fetch.call_count, 3)
        self.assertEqual(service.snapshot.apac, [final])

    async def test_closed_failure_has_bounded_retries(self):
        source = EltdxSource()
        service = MarketService(source, "test")
        read = source.collectors()["N225"][1]
        stop = asyncio.Event()
        with (
            patch(
                "ashboard.sources.eltdx.read_apac_quote",
                return_value=Quote(
                    symbol="N225",
                    name="日经",
                    market="JP",
                    currency="JPY",
                    chart_state="failed",
                ),
            ) as fetch,
            patch("ashboard.service.market_schedule", return_value=(False, 3600)),
        ):
            task = asyncio.create_task(service._collect(stop, "N225", 0.01, read))
            await asyncio.sleep(0.45)
            stop.set()
            await task
        self.assertEqual(fetch.call_count, 4)


if __name__ == "__main__":
    unittest.main()
