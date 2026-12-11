import asyncio
import logging
from collections.abc import Callable
from contextlib import suppress
from datetime import UTC, datetime
from typing import Protocol

from ashboard.models import MarketSnapshot, MarketUpdate, Quote

log = logging.getLogger(__name__)


class MarketSource(Protocol):
    def collectors(
        self,
    ) -> dict[str, tuple[float, Callable[[], MarketUpdate | None]]]: ...


def apply_update(
    snapshot: MarketSnapshot, update: MarketUpdate, index_order: tuple[str, ...]
) -> MarketSnapshot:
    fields = update.model_fields_set & {
        "generated_at",
        "trade_date",
        "phase",
        "apac",
        "globals",
        "turnover",
        "funding",
        "rankings",
        "anomalies",
        "anomaly_charts",
    }
    changed = {field: getattr(update, field) for field in fields}

    if update.index_quotes or update.index_charts or update.hong_kong is not None:
        indexes = {quote.symbol: quote for quote in snapshot.indexes}
        for chart in update.index_charts or ():
            previous = indexes.get(chart.symbol)
            indexes[chart.symbol] = (
                previous.model_copy(update={"points": chart.points})
                if previous
                else chart
            )
        for quote in update.index_quotes or ():
            previous = indexes.get(quote.symbol)
            indexes[quote.symbol] = (
                quote.model_copy(update={"points": previous.points})
                if previous
                else quote
            )
        if update.hong_kong is not None:
            indexes[update.hong_kong.symbol] = update.hong_kong
        ordered = [indexes.pop(symbol) for symbol in index_order if symbol in indexes]
        changed["indexes"] = [*ordered, *indexes.values()]

    breadth = {}
    if update.breadth_counts is not None:
        breadth.update(
            {
                key: getattr(update.breadth_counts, key)
                for key in type(update.breadth_counts).model_fields
            }
        )
    if update.breadth_points is not None:
        breadth["points"] = update.breadth_points
    if update.breadth_distribution is not None:
        breadth["distribution_feed"] = update.breadth_distribution.feed
        breadth["bins"] = update.breadth_distribution.bins
    if breadth:
        changed["breadth"] = snapshot.breadth.model_copy(update=breadth)

    return snapshot.model_copy(update=changed)


class MarketService:
    def __init__(
        self, source: MarketSource, source_name: str, index_order: tuple[str, ...] = ()
    ) -> None:
        self.source = source
        self.index_order = index_order
        self.snapshot = MarketSnapshot(
            source=source_name, generated_at=datetime.now(UTC)
        )
        self.updated = asyncio.Condition()
        self.revision = 0
        self._latest: dict[str, tuple[int, object]] = {}
        self._latest_indexes: dict[str, dict[str, tuple[int, Quote]]] = {
            "index_quotes": {},
            "index_charts": {},
        }

    async def run(self, stop: asyncio.Event) -> None:
        await asyncio.gather(
            *(
                self._collect(stop, name, interval, read)
                for name, (interval, read) in self.source.collectors().items()
            )
        )

    async def _collect(
        self,
        stop: asyncio.Event,
        name: str,
        interval: float,
        read: Callable[[], MarketUpdate | None],
    ) -> None:
        loop = asyncio.get_running_loop()
        while not stop.is_set():
            started = loop.time()
            try:
                update = await asyncio.to_thread(read)
            except Exception:
                log.exception("Market collection failed: %s", name)
            else:
                if update is not None and update.model_fields_set:
                    async with self.updated:
                        update.generated_at = datetime.now(UTC)
                        self.snapshot = apply_update(
                            self.snapshot, update, self.index_order
                        )
                        self.revision += 1
                        for field in update.model_fields_set:
                            value = getattr(update, field)
                            if field in self._latest_indexes:
                                for quote in value or ():
                                    self._latest_indexes[field][quote.symbol] = (
                                        self.revision,
                                        quote,
                                    )
                            else:
                                self._latest[field] = self.revision, value
                        self.updated.notify_all()
            with suppress(TimeoutError):
                delay = max(0.1, interval - (loop.time() - started))
                await asyncio.wait_for(stop.wait(), timeout=delay)

    async def after(self, revision: int) -> tuple[int, MarketUpdate]:
        async with self.updated:
            await self.updated.wait_for(lambda: self.revision > revision)
            # Keep one value per section so slow subscribers can catch up without a queue.
            changed = {
                field: value
                for field, (version, value) in self._latest.items()
                if version > revision
            }
            for field, indexes in self._latest_indexes.items():
                quotes = [
                    quote for version, quote in indexes.values() if version > revision
                ]
                if quotes:
                    changed[field] = quotes
            return self.revision, MarketUpdate.model_construct(**changed)
