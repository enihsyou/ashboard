import asyncio
from collections.abc import AsyncGenerator, Sequence
from math import ceil

from eltdx import TdxClient
from eltdx.models.quote import QuoteRefreshRecord

from ashboard.models import Feed, Quote
from ashboard.sources.quotes import make_quote


async def live_quotes(
    symbols: Sequence[str],
    deadline: float,
    *,
    stop: asyncio.Event | None = None,
) -> AsyncGenerator[list[QuoteRefreshRecord], None]:
    loop = asyncio.get_running_loop()
    codes = tuple(dict.fromkeys(symbols))
    client = TdxClient.from_hosts(
        timeout=3, pool_size=ceil(len(codes) / 100), probe_hosts=False
    )
    records: list[QuoteRefreshRecord] = []
    subscription = client.quotes.subscribe(
        codes, records.append, reactivate_interval=None
    )

    def close() -> None:
        try:
            subscription.close()
        finally:
            client.close()

    work = loop.run_in_executor(None, subscription.activate)
    try:
        initial = await asyncio.shield(work)
        if loop.time() < deadline and (stop is None or not stop.is_set()):
            yield list(initial.records)
        while (remaining := deadline - loop.time()) > 0 and (
            stop is None or not stop.is_set()
        ):
            work = loop.run_in_executor(
                # This timeout checks for shutdown without sending a quote request.
                None,
                lambda: subscription.run_once(timeout=min(0.5, remaining)),
            )
            await asyncio.shield(work)
            if (
                records
                and loop.time() < deadline
                and (stop is None or not stop.is_set())
            ):
                yield records.copy()
                records.clear()
    finally:

        async def finish() -> None:
            # A cancelled SSE request may leave a native read in progress.
            await asyncio.wait((work,))
            work.exception()
            await asyncio.to_thread(close)

        await asyncio.shield(finish())


def quote_from_refresh(
    row: QuoteRefreshRecord, name: str, market: str, feed: Feed
) -> Quote:
    return make_quote(
        row.full_code,
        name,
        market,
        last=row.last_price,
        previous=row.last_close_price,
        points=[],
        feed=feed,
        currency="CNY",
    )
