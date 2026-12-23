import asyncio
from collections.abc import AsyncGenerator, Sequence
from math import ceil

from eltdx.models.quote import QuoteRefreshRecord

from ashboard.constants import STREAM_STOP_CHECK, SUBSCRIPTION_BATCH
from ashboard.instruments import Instrument, make_quote
from ashboard.models import Feed, Quote, StockQuote
from ashboard.sources.clients import tdx_client


async def live_quotes(
    symbols: Sequence[str],
    deadline: float,
    *,
    stop: asyncio.Event | None = None,
) -> AsyncGenerator[list[QuoteRefreshRecord], None]:
    loop = asyncio.get_running_loop()
    codes = tuple(dict.fromkeys(symbols))
    client = tdx_client(pool_size=ceil(len(codes) / SUBSCRIPTION_BATCH))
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
                lambda: subscription.run_once(timeout=min(STREAM_STOP_CHECK, seconds)),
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
    row: QuoteRefreshRecord, instrument: Instrument, feed: Feed
) -> Quote:
    return make_quote(
        Quote if instrument.kind == "index" else StockQuote,
        instrument,
        last=row.last_price,
        previous=row.last_close_price,
        feed=feed,
    )
