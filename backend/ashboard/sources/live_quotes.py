import asyncio
import logging
from collections.abc import AsyncGenerator, Sequence
from contextlib import aclosing
from contextvars import copy_context
from datetime import datetime
from math import ceil
from time import monotonic

from eltdx.models.quote import QuoteRefreshRecord

from ashboard.calendar import SHANGHAI, continuous_open
from ashboard.constants import STREAM_STOP_CHECK, SUBSCRIPTION_BATCH
from ashboard.instruments import DOMESTIC_INDEXES, INDEXES, Instrument, make_quote
from ashboard.metrics import upstream
from ashboard.models import Feed, Observation, Quote
from ashboard.sources.clients import tdx_client
from ashboard.sources.market_history import MarketHistory
from ashboard.sources.totals import market_feed

log = logging.getLogger("uvicorn.error")


async def live_quotes(
    symbols: Sequence[str],
    deadline: float,
    *,
    stop: asyncio.Event | None = None,
) -> AsyncGenerator[list[QuoteRefreshRecord]]:
    """先发送首批报价再转发变更。截止时间用事件循环的绝对秒数，提前退出须关闭生成器。"""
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

    # Only activation requests a snapshot. run_once also wakes on local timeouts.
    work = loop.run_in_executor(
        None, copy_context().run, upstream("tdx")(subscription.activate)
    )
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


def quote_from_refresh[T: Quote](
    quote_type: type[T], row: QuoteRefreshRecord, instrument: Instrument, feed: Feed
) -> T:
    """将订阅推送转换为报价，普通快照用 quote_from_snapshot。"""
    return make_quote(
        quote_type,
        instrument,
        last=row.last_price,
        previous=row.last_close_price,
        feed=feed,
    )


async def stream_index_quotes(
    history: MarketHistory, stop: asyncio.Event, deadline: float
) -> AsyncGenerator[Observation | None]:
    started = monotonic()
    now = datetime.now(SHANGHAI)
    opening = continuous_open(now)
    baseline: dict[str, float] = {}
    activated = changed = False
    log.info("指数订阅开始，时间 %s", now.isoformat())
    async with aclosing(live_quotes(DOMESTIC_INDEXES, deadline, stop=stop)) as updates:
        async for records in updates:
            now = datetime.now(SHANGHAI)
            if not activated:
                log.info(
                    "指数订阅激活，时间 %s，耗时 %.3f 秒",
                    now.isoformat(),
                    monotonic() - started,
                )
                activated = True
            if not changed:
                for row in records:
                    old = baseline.get(row.full_code)
                    baseline[row.full_code] = row.last_price
                    if now >= opening and old is not None and old != row.last_price:
                        log.info(
                            "指数首次变价 %s，时间 %s，距开盘 %.3f 秒",
                            row.full_code,
                            now.isoformat(),
                            (now - opening).total_seconds(),
                        )
                        changed = True
                        break
            if now < opening or history.dates[0] not in (None, now.date()):
                yield None
                continue
            feed = market_feed(now)
            quotes = [
                quote_from_refresh(Quote, row, INDEXES[row.full_code], feed)
                for row in records
            ]
            yield Observation(quotes=quotes) if quotes else None
