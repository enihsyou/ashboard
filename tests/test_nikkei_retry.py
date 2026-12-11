import asyncio
import unittest
from unittest.mock import patch

from ashboard.models import MarketUpdate, Quote
from ashboard.service import MarketService


class NikkeiRetryTests(unittest.IsolatedAsyncioTestCase):
    async def test_closed_failure_retries_until_success(self):
        stop = asyncio.Event()
        states = []

        def read():
            states.append("failed" if len(states) < 2 else "ready")
            if states[-1] == "ready":
                stop.set()
            return MarketUpdate(
                apac=[Quote(symbol="N225", name="日经", chart_state=states[-1])]
            )

        service = MarketService(None, "test")
        with patch("ashboard.service.market_schedule", return_value=(False, 3600)):
            await asyncio.wait_for(
                service._collect(stop, "N225", 0.01, read), timeout=2
            )
        self.assertEqual(states, ["failed", "failed", "ready"])
        self.assertEqual(service.snapshot.apac[0].chart_state, "ready")

    async def test_closed_failure_has_bounded_retries(self):
        calls = []

        def read():
            calls.append(1)
            return MarketUpdate(
                apac=[Quote(symbol="N225", name="日经", chart_state="failed")]
            )

        service = MarketService(None, "test")
        stop = asyncio.Event()
        with patch("ashboard.service.market_schedule", return_value=(False, 3600)):
            task = asyncio.create_task(service._collect(stop, "N225", 0.01, read))
            await asyncio.sleep(0.45)
            stop.set()
            await task
        self.assertEqual(len(calls), 4)


if __name__ == "__main__":
    unittest.main()
