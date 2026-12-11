import asyncio
import logging
from contextlib import suppress
from datetime import UTC, datetime
from typing import Protocol

from ashboard.models import MarketSnapshot

log = logging.getLogger(__name__)


class MarketSource(Protocol):
    def read(self) -> MarketSnapshot: ...


class MarketService:
    def __init__(
        self, source: MarketSource, source_name: str, interval: float = 5
    ) -> None:
        self.source = source
        self.source_name = source_name
        self.interval = interval
        self.snapshot = MarketSnapshot(
            source=source_name, generated_at=datetime.now(UTC)
        )
        self.updated = asyncio.Condition()

    async def run(self, stop: asyncio.Event) -> None:
        loop = asyncio.get_running_loop()
        while not stop.is_set():
            started = loop.time()
            try:
                current = await asyncio.to_thread(self.source.read)
            except Exception:
                log.exception("Market snapshot collection failed")
                current = MarketSnapshot(
                    source=self.source_name, generated_at=datetime.now(UTC)
                )
            async with self.updated:
                self.snapshot = current
                self.updated.notify_all()
            with suppress(TimeoutError):
                delay = max(1.0, self.interval - (loop.time() - started))
                await asyncio.wait_for(stop.wait(), timeout=delay)

    async def after(self, previous: MarketSnapshot) -> MarketSnapshot:
        async with self.updated:
            await self.updated.wait_for(lambda: self.snapshot is not previous)
            return self.snapshot
