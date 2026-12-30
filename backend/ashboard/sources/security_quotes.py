"""Share one TDX subscription for the union of live stock and ETF requests."""

import asyncio
from collections.abc import AsyncGenerator
from contextlib import aclosing
from dataclasses import dataclass, field
from datetime import datetime

from eltdx.models.quote import QuoteRefreshRecord

from ashboard.calendar import SHANGHAI
from ashboard.instruments import security
from ashboard.metrics import upstream_op
from ashboard.models import SecurityQuote
from ashboard.sources.live_quotes import live_quotes, quote_from_refresh
from ashboard.sources.totals import market_feed


@dataclass(eq=False, slots=True)
class _Listener:
    symbols: frozenset[str]
    ready: asyncio.Event = field(default_factory=asyncio.Event)
    pending: dict[str, SecurityQuote] = field(default_factory=dict)

    def offer(self, quotes: dict[str, SecurityQuote]) -> None:
        # A slow SSE client only retains the latest price per requested symbol.
        for symbol in self.symbols.intersection(quotes):
            self.pending[symbol] = quotes[symbol]
        if self.pending:
            self.ready.set()


class SecurityQuotePool:
    def __init__(self) -> None:
        self._listeners: set[_Listener] = set()
        self._latest: dict[str, SecurityQuote] = {}
        self._symbols: set[str] = set()
        self._changed = asyncio.Event()
        self._released = asyncio.Event()
        self._released.set()
        self._reader: asyncio.Task[None] | None = None

    def _sync(self) -> None:
        symbols = {
            symbol for listener in self._listeners for symbol in listener.symbols
        }
        if symbols == self._symbols:
            return
        for symbol in self._symbols - symbols:
            self._latest.pop(symbol, None)
        self._symbols = symbols
        self._changed.set()

    async def subscribe(
        self, symbols: list[str], deadline: float
    ) -> AsyncGenerator[list[SecurityQuote]]:
        """合并订阅并为每个标的只保留最新报价。共享读取的截止时间按事件循环时钟计秒。"""
        listener = _Listener(frozenset(symbols))
        self._listeners.add(listener)
        self._sync()
        listener.offer(self._latest)
        if self._reader is None:
            with upstream_op("stock_quotes"):
                self._reader = asyncio.create_task(self._run(deadline))
        reader = self._reader
        try:
            while True:
                await listener.ready.wait()
                listener.ready.clear()
                if listener.pending:
                    batch, listener.pending = listener.pending, {}
                    yield list(batch.values())
                if reader.done():
                    # Let the SSE route handle session boundaries and retryable errors.
                    await reader
                    return
        finally:
            self._listeners.discard(listener)
            self._sync()
            if not self._listeners and not reader.done():
                await self._released.wait()

    async def _run(self, deadline: float) -> None:
        try:
            while self._symbols and asyncio.get_running_loop().time() < deadline:
                self._changed = asyncio.Event()
                self._released = asyncio.Event()
                async with aclosing(
                    live_quotes(sorted(self._symbols), deadline, stop=self._changed)
                ) as updates:
                    async for records in updates:
                        self._publish(records)
                self._released.set()
                if not self._changed.is_set():
                    break
        finally:
            self._released.set()
            for listener in self._listeners:
                listener.ready.set()
            self._listeners.clear()
            self._latest.clear()
            self._symbols.clear()
            self._reader = None

    def _publish(self, records: list[QuoteRefreshRecord]) -> None:
        now = datetime.now(SHANGHAI)
        feed = market_feed(now, now)
        batch = {
            row.full_code: quote_from_refresh(
                SecurityQuote, row, security(row.full_code, row.full_code), feed
            )
            for row in records
            if row.full_code in self._symbols
        }
        self._latest.update(batch)
        for listener in self._listeners:
            listener.offer(batch)
