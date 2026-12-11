import asyncio
import logging
from collections.abc import Callable, Iterator
from contextlib import contextmanager, suppress
from datetime import UTC, datetime
from typing import Protocol

from ashboard.models import MarketSnapshot, MarketUpdate, Quote
from ashboard.schedule import market_schedule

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
        "turnover",
        "funding",
        "shanghai_funding",
        "rankings",
        "anomalies",
    }
    changed = {field: getattr(update, field) for field in fields}

    if update.index_quotes or update.index_charts or update.hong_kong is not None:
        indexes = {quote.symbol: quote for quote in snapshot.indexes}
        for chart in update.index_charts or ():
            previous = indexes.get(chart.symbol)
            if chart.chart_state == "failed" and previous and previous.points:
                continue
            indexes[chart.symbol] = (
                previous.model_copy(
                    update={
                        "points": chart.points,
                        "chart_state": chart.chart_state,
                        "chart_feed": chart.chart_feed,
                    }
                )
                if previous
                else chart
            )
        for quote in update.index_quotes or ():
            previous = indexes.get(quote.symbol)
            indexes[quote.symbol] = (
                quote.model_copy(
                    update={
                        "points": previous.points,
                        "chart_state": previous.chart_state,
                        "chart_feed": previous.chart_feed,
                    }
                )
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
    if update.breadth_points_state is not None:
        breadth["points_state"] = update.breadth_points_state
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
        self._subscribers = 0
        self._stop = asyncio.Event()
        self._worker: asyncio.Task[None] | None = None
        self._warming: set[str] = set()
        self._warmed = asyncio.Event()
        self._latest: dict[str, tuple[int, object]] = {}
        self._latest_indexes: dict[str, dict[str, tuple[int, Quote]]] = {
            "index_quotes": {},
            "index_charts": {},
        }

    @contextmanager
    def subscribe(self) -> Iterator[None]:
        if self._subscribers == 0:
            self._stop = asyncio.Event()
            if self._worker is None or self._worker.done():
                self._worker = asyncio.create_task(self._run())
        self._subscribers += 1
        try:
            yield
        finally:
            self._subscribers -= 1
            if self._subscribers == 0:
                self._stop.set()

    async def warmup(self) -> None:
        self._warming = set(self.source.collectors())
        if not self._warming:
            return
        self._warmed.clear()
        with self.subscribe():
            await self._warmed.wait()

    async def close(self) -> None:
        self._stop.set()
        if self._worker is not None:
            await self._worker
            self._worker = None

    async def _run(self) -> None:
        while not self._stop.is_set():
            # Drain dispatched reads before a reconnect starts another collection.
            stop = self._stop
            await asyncio.gather(
                *(
                    self._collect(stop, name, interval, read)
                    for name, (interval, read) in self.source.collectors().items()
                )
            )
            if stop is self._stop:
                return

    async def _collect(
        self,
        stop: asyncio.Event,
        name: str,
        interval: float,
        read: Callable[[], MarketUpdate | None],
    ) -> None:
        loop = asyncio.get_running_loop()
        closed_retries = 0
        while not stop.is_set():
            started = loop.time()
            _, until_boundary = market_schedule(name, datetime.now(UTC))
            failed_nikkei = False
            try:
                update = await asyncio.to_thread(read)
            except Exception:
                log.exception("Market collection failed: %s", name)
                failed_nikkei = name == "N225"
            else:
                failed_nikkei = (
                    name == "N225" and update is not None and update._apac_read_failed
                )
                if update is not None and update.model_fields_set:
                    async with self.updated:
                        update.generated_at = datetime.now(UTC)
                        prior_charts = {
                            quote.symbol
                            for quote in self.snapshot.indexes
                            if quote.points
                        }
                        self.snapshot = apply_update(
                            self.snapshot, update, self.index_order
                        )
                        self.revision += 1
                        for field in update.model_fields_set:
                            value = getattr(update, field)
                            if field in self._latest_indexes:
                                for quote in value or ():
                                    if (
                                        field == "index_charts"
                                        and quote.chart_state == "failed"
                                        and quote.symbol in prior_charts
                                    ):
                                        continue
                                    self._latest_indexes[field][quote.symbol] = (
                                        self.revision,
                                        quote,
                                    )
                            else:
                                self._latest[field] = self.revision, value
                        self.updated.notify_all()
            if name in self._warming:
                self._warming.remove(name)
                if not self._warming:
                    self._warmed.set()
            with suppress(TimeoutError):
                active, boundary = market_schedule(name, datetime.now(UTC))
                if loop.time() - started >= until_boundary:
                    continue
                if active or not failed_nikkei:
                    closed_retries = 0
                retry = not active and failed_nikkei and closed_retries < 3
                if retry:
                    closed_retries += 1
                delay = (
                    min(max(0.1, interval - (loop.time() - started)), boundary)
                    if active or retry
                    else boundary
                )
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
            return self.revision, MarketUpdate.model_construct(None, **changed)
