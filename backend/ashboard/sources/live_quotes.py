import asyncio
from collections.abc import AsyncGenerator, Sequence
from math import ceil

from eltdx.models.quote import QuoteRefreshRecord

from ashboard.models import Feed, Quote
from ashboard.sources.clients import tdx_client
from ashboard.sources.quotes import make_quote


async def live_quotes(
    symbols: Sequence[str],
    deadline: float,
    *,
    stop: asyncio.Event | None = None,
) -> AsyncGenerator[list[QuoteRefreshRecord], None]:
    loop = asyncio.get_running_loop()
    codes = tuple(dict.fromkeys(symbols))
    client = tdx_client(pool_size=ceil(len(codes) / 100))
    records: list[QuoteRefreshRecord] = []
    # Without periodic renewal the server can silently stop pushing quotes.
    subscription = client.quotes.subscribe(codes, records.append)

    def remaining() -> float:
        if stop is not None and stop.is_set():
            return 0
        return deadline - loop.time()

    def close() -> None:
        try:
            subscription.close()
        finally:
            client.close()

    work = loop.run_in_executor(None, subscription.activate)
    try:
        initial = await asyncio.shield(work)
        if remaining() > 0:
            yield list(initial.records)
        while (seconds := remaining()) > 0:
            work = loop.run_in_executor(
                # This timeout checks for shutdown without sending a quote request.
                None,
                lambda: subscription.run_once(timeout=min(0.5, seconds)),
            )
            await asyncio.shield(work)
            if records and remaining() > 0:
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
        Quote,
        row.full_code,
        name,
        market,
        last=row.last_price,
        previous=row.last_close_price,
        points=[],
        feed=feed,
        currency="CNY",
    )
