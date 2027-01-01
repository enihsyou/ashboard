import asyncio
import unittest
from datetime import date, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from eltdx import TdxClient
from fastapi import HTTPException
from pydantic import TypeAdapter, ValidationError

from ashboard.api import securities as dashboard
from ashboard.calendar import SHANGHAI
from ashboard.instruments import INDEXES, make_quote, price_decimals, security
from ashboard.models import MarketState, Quote, SecurityQuote
from ashboard.sources.eltdx import EltdxSource
from ashboard.sources.live_quotes import live_quotes
from ashboard.sources.security_quotes import SecurityQuotePool
from tests.metric_samples import cache_waiter, expect_lookups, expect_upstream


class SecurityQuoteTests(unittest.IsolatedAsyncioTestCase):
    def test_quote_symbols_include_etfs(
        self,
    ):
        symbols = "sh600000,sh510300,sh551580,sz159915,sz158001"
        adapter = TypeAdapter(dashboard.SecuritySymbols)
        self.assertEqual(adapter.validate_python(symbols), symbols)
        with self.assertRaises(ValidationError):
            adapter.validate_python("sh600000,sh000001")
        for symbol in symbols.split(",")[1:]:
            dashboard.require_symbol(symbol)
            self.assertEqual(security(symbol, "ETF").kind, "etf")
        with self.assertRaises(HTTPException):
            dashboard.require_symbol("sh000001")

    def test_instrument_precision_and_unavailable_prices(self):
        stock = security("sz000001", "平安银行")
        etf = security("sh510300", "沪深300")
        self.assertEqual(len(INDEXES), 8)
        for item in INDEXES.values():
            self.assertEqual(item.kind, "index")
            self.assertEqual(price_decimals(item.kind), 2)
        for item, expected in [(stock, (0.12, 1.2)), (etf, (0.123, 1.23))]:
            quote = make_quote(SecurityQuote, item, last=10.123, previous=10)
            self.assertEqual(quote.kind, item.kind)
            self.assertEqual((quote.change, quote.change_pct), expected)
            self.assertTrue(
                {"amount", "turnover_pct", "market", "currency"}.isdisjoint(
                    quote.model_dump()
                )
            )
        with self.assertLogs("ashboard.instruments", "WARNING"):
            invalid = make_quote(Quote, stock, last=float("inf"), previous=0)
        self.assertIsNone(invalid.price)
        self.assertIsNone(invalid.change_pct)

    async def test_cross_device_quote_union_baseline_and_release(self):
        pool = SecurityQuotePool()
        deadline = asyncio.get_running_loop().time() + 60
        opened = []
        closed = []

        async def updates(symbols, until, *, stop):
            self.assertEqual(until, deadline)
            self.assertEqual(opened, closed)
            opened.append(symbols)
            try:
                yield [
                    SimpleNamespace(
                        full_code=s, last_price=10 + len(opened), last_close_price=10
                    )
                    for s in symbols
                ]
                await stop.wait()
            finally:
                closed.append(symbols)

        stock, fund = "sh600000", "sz159915"

        def prices(rows):
            return {row.symbol: row.price for row in rows}

        with patch("ashboard.sources.security_quotes.live_quotes", updates):
            async with asyncio.timeout(2):
                tv = pool.subscribe([stock, stock], deadline)
                phone = pool.subscribe([stock], deadline)
                pc = pool.subscribe([fund], deadline)
                self.assertEqual(prices(await anext(tv)), {stock: 11})
                self.assertEqual(prices(await anext(phone)), {stock: 11})
                self.assertEqual(opened, [[stock]])
                self.assertEqual(prices(await anext(pc)), {fund: 12})
                self.assertEqual(prices(await anext(tv)), {stock: 12})
                self.assertEqual(prices(await anext(phone)), {stock: 12})
                await tv.aclose()
                await phone.aclose()
                self.assertEqual(prices(await anext(pc)), {fund: 13})
                await pc.aclose()
                self.assertEqual(opened, [[stock], [stock, fund], [fund]])
                self.assertEqual(opened, closed)

    async def test_shared_reader_failure_reaches_subscribers_and_allows_retry(self):
        pool = SecurityQuotePool()
        deadline = asyncio.get_running_loop().time() + 60

        async def fail(symbols, until, *, stop):
            yield []
            raise OSError("disconnected")

        with patch("ashboard.sources.security_quotes.live_quotes", fail):
            results = await asyncio.gather(
                *(anext(pool.subscribe(["sh600000"], deadline)) for _ in range(2)),
                return_exceptions=True,
            )
            self.assertTrue(all(isinstance(error, OSError) for error in results))
            with self.assertRaises(OSError):
                await anext(pool.subscribe(["sh600000"], deadline))

    async def test_stock_stream_forwards_quotes_and_closes_subscription(self):
        now = datetime(2026, 12, 11, 10, tzinfo=SHANGHAI)
        current = MarketState(
            source="test", generated_at=now, phase="open", trade_date=date(2026, 12, 11)
        )
        quote = Quote(symbol="sz000001", name="平安银行", price=12)
        closed = False

        async def updates(symbols, _deadline):
            nonlocal closed
            self.assertEqual(symbols, ["sz000001", "sh600000"])
            try:
                yield [quote]
            finally:
                closed = True

        with (
            patch.object(dashboard.market.engine, "state", current),
            patch.object(dashboard, "datetime") as clock,
            patch.object(dashboard.source.queries, "stream_security_quotes", updates),
        ):
            clock.now.return_value = now
            stream = dashboard.security_quotes("sz000001,sh600000")
            self.assertEqual((await anext(stream)).data, [quote])
            await stream.aclose()
            self.assertTrue(closed)

    async def test_no_quotes_during_lunch_even_with_an_outdated_phase(self):
        now = datetime(2026, 12, 11, 12, tzinfo=SHANGHAI)
        current = MarketState(
            source="test", generated_at=now, phase="open", trade_date=date(2026, 12, 11)
        )
        with (
            patch.object(dashboard.market.engine, "state", current),
            patch.object(dashboard, "datetime") as clock,
            patch.object(dashboard.source.queries, "stream_security_quotes") as read,
            patch.object(dashboard.asyncio, "sleep", side_effect=TimeoutError) as sleep,
        ):
            clock.now.return_value = now
            with self.assertRaises(TimeoutError):
                await anext(dashboard.security_quotes("sz000001"))
            read.assert_not_called()
            sleep.assert_awaited_once_with(3600)

    def test_security_snapshots_batch_unique_symbols_without_minute_data(self):
        quote = Quote(symbol="sz000001", name="平安银行", price=12)
        with patch.object(
            dashboard.source.queries, "read_security_quotes", return_value=[quote]
        ) as read:
            result = dashboard.security_snapshots("sz000001,sh600000,sz000001")
        read.assert_called_once_with(["sz000001", "sh600000"])
        self.assertEqual(result, [quote])

    async def test_stopping_live_quotes_releases_subscription_and_client(self):
        stop = asyncio.Event()
        with patch.object(TdxClient, "from_hosts") as factory:
            client = factory.return_value
            subscription = client.quotes.subscribe.return_value
            subscription.activate.return_value = SimpleNamespace(records=[])
            stream = live_quotes(
                ["sh600000"] * 2, asyncio.get_running_loop().time() + 60, stop=stop
            )
            self.assertEqual(await anext(stream), [])
            stop.set()
            with self.assertRaises(StopAsyncIteration):
                await anext(stream)
            self.assertEqual(client.quotes.subscribe.call_args.args[0], ("sh600000",))
            self.assertNotIn(
                "reactivate_interval", client.quotes.subscribe.call_args.kwargs
            )
            subscription.run_once.assert_not_called()
            subscription.close.assert_called_once()
            client.close.assert_called_once()

    @staticmethod
    def snapshot(symbol):
        return SimpleNamespace(
            full_code=symbol, last_price=11, pre_close_price=10, amount=0, total_hand=0
        )

    def test_snapshots_retry_missing_symbols_and_refresh_at_three_seconds(self):
        expect_lookups(self, "stock_quotes", load=4, memory=2)
        expect_upstream(self, "tdx", "stock_quotes", success=3)
        read = EltdxSource().queries.read_security_quotes
        a, b = "sh600000", "sz000001"
        with (
            patch.object(TdxClient, "from_hosts") as factory,
            patch("ashboard.sources.queries.datetime", wraps=datetime) as clock,
            patch("ashboard.cache_utils.monotonic", return_value=0) as elapsed,
        ):
            clock.now.return_value = datetime(2026, 12, 11, 10, tzinfo=SHANGHAI)
            snapshots = factory.return_value.quotes.get_snapshots
            snapshots.side_effect = [
                [self.snapshot(a)],
                [self.snapshot(b)],
                [self.snapshot(a)],
            ]
            self.assertEqual(read([]), [])
            factory.assert_not_called()
            with self.assertLogs("ashboard.sources.quotes"):
                (first,) = read([a, b])
            elapsed.return_value = 2
            clock.now.return_value += timedelta(seconds=2)
            second, cached = read([b, a, b])
            self.assertIs(first, cached)
            self.assertEqual(second.symbol, b)
            elapsed.return_value = 3
            clock.now.return_value += timedelta(seconds=1)
            fresh, cached = read([a, b])
            self.assertIs(second, cached)
            self.assertNotEqual(fresh.feed.as_of, first.feed.as_of)
            self.assertEqual(
                [call.args[0] for call in snapshots.call_args_list],
                [(a, b), (b,), (a,)],
            )

    async def test_snapshots_share_lunch_read_until_afternoon_open(self):
        expect_lookups(self, "stock_quotes", load=2, memory=1, wait=1)
        waiting = cache_waiter(self, "stock_quotes")
        read = EltdxSource().queries.read_security_quotes
        symbol = "sh600000"
        noon = datetime(2026, 12, 11, 12, tzinfo=SHANGHAI)
        with (
            patch.object(TdxClient, "from_hosts") as factory,
            patch("ashboard.sources.queries.datetime", wraps=datetime) as clock,
            patch("ashboard.cache_utils.monotonic", return_value=0) as elapsed,
            patch("ashboard.sources.queries.monotonic", elapsed),
        ):
            clock.now.return_value = noon
            snapshots = factory.return_value.quotes.get_snapshots
            snapshots.side_effect = lambda *args, **kwargs: (
                waiting.wait(2) and [self.snapshot(symbol)]
            )
            first, shared = await asyncio.gather(
                asyncio.to_thread(read, [symbol]), asyncio.to_thread(read, [symbol])
            )
            self.assertEqual(first, shared)
            elapsed.return_value = 3599
            clock.now.return_value = noon + timedelta(seconds=3599)
            self.assertEqual(read([symbol])[0].feed.as_of, noon)
            snapshots.assert_called_once()
            elapsed.return_value = 3600
            clock.now.return_value = noon + timedelta(hours=1)
            self.assertEqual(read([symbol])[0].feed.as_of, clock.now.return_value)
            self.assertEqual(snapshots.call_count, 2)

    async def test_alert_snapshots_keep_successful_batches_when_another_fails(self):
        symbols = [f"sh{600000 + i}" for i in range(81)]
        row = self.snapshot(symbols[-1])
        with (
            patch.object(TdxClient, "from_hosts") as factory,
            self.assertLogs("ashboard.sources.clients"),
        ):
            snapshots = factory.return_value.quotes.get_snapshots
            snapshots.side_effect = [TimeoutError(), [row]]
            quotes = EltdxSource().queries.read_security_quotes(symbols)
        self.assertEqual(
            [len(call.args[0]) for call in snapshots.call_args_list], [80, 1]
        )
        self.assertEqual(
            [(q.symbol, q.change_pct) for q in quotes],
            [("sh600080", 10)],
        )
