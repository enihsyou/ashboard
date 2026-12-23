"""One final read per market, independent of the dashboard subscription."""

import asyncio
import logging
from contextlib import closing
from datetime import datetime

from ashboard.calendar import (
    CALENDARS,
    DAY,
    HONG_KONG,
    MAINLAND,
    SHANGHAI,
    next_weekday,
)
from ashboard.constants import SETTLEMENT_DELAY
from ashboard.history import HistoryArchive, Minutes
from ashboard.instruments import APAC_SYMBOLS, DOMESTIC_INDEXES, HK_INDEX, INDEXES
from ashboard.models import MarketSnapshot, MarketUpdate
from ashboard.service import MarketService
from ashboard.sources.eastmoney import read_market_flow
from ashboard.sources.eltdx import EltdxSource

MARKETS = {
    "funding": MAINLAND,
    "index charts": MAINLAND,
    "Hong Kong": HONG_KONG,
    **{symbol: CALENDARS[INDEXES[symbol].session_key] for symbol in APAC_SYMBOLS},
}


def deadlines(now: datetime) -> dict[datetime, list[str]]:
    times: dict[datetime, list[str]] = {}
    for name, market in MARKETS.items():
        for session in market.continuous:
            stamp = (
                datetime.combine(now.date(), session.end, SHANGHAI) + SETTLEMENT_DELAY
            )
            day = next_weekday(now.date() + DAY if stamp <= now else now.date())
            times.setdefault(datetime.combine(day, stamp.timetz()), []).append(name)
    return times


def finish(
    archive: HistoryArchive, snapshot: MarketSnapshot, name: str, now: datetime
) -> None:
    market = MARKETS[name]
    day = now.date()
    # Use a completed closing read from a live viewer before requesting more.
    ready = MarketUpdate(
        index_charts=[
            q
            for q in snapshot.indexes
            if q.chart_feed and q.chart_feed.status == "closed"
        ]
    )
    if snapshot.funding.feed.status == "closed":
        ready.funding = snapshot.funding
    ready.apac = [
        q
        for q in [*snapshot.apac, *snapshot.indexes]
        if q.symbol not in DOMESTIC_INDEXES and q.feed.status == "closed"
    ]
    archive.record_update(ready, now)
    if now.time() < market.close:
        return
    saved = Minutes.read(archive.directory / f"{day}.jsonl")
    if name == "funding":
        if len(saved.funding) >= market.duration:
            return
        funding = read_market_flow(day, now)
        if funding and funding.points:
            archive.record_update(MarketUpdate(funding=funding), now)
    else:
        if name == "index charts":
            if all(
                len(saved.momentum.get(symbol, {})) >= market.duration
                for symbol in DOMESTIC_INDEXES
            ):
                return
        else:
            symbol = HK_INDEX.symbol if name == "Hong Kong" else name
            old = saved.overseas.get(symbol)
            if (
                old
                and len(old.points) >= market.duration
                and old.points[-1].time >= market.close.strftime("%H:%M")
            ):
                return
        # Never share a connection or session gate with a live collector.
        with closing(EltdxSource()) as source:
            update = source.collectors()[name].read()
        if update is not None:
            archive.record_update(update, now)


async def run_closing(market: MarketService) -> None:
    archive = market.archive
    if archive is None:
        return
    while True:
        now = datetime.now(SHANGHAI)
        stamp, names = min(deadlines(now).items())
        await asyncio.sleep((stamp - now).total_seconds())
        for name in names:
            try:
                await asyncio.to_thread(finish, archive, market.snapshot, name, stamp)
            except Exception:
                logging.getLogger(__name__).exception(
                    "Closing read failed for %s", name
                )
        await market.flush_cache()
