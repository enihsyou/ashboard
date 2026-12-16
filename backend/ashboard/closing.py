"""One final read per market, independent of the dashboard subscription."""

import asyncio
import logging
from contextlib import closing
from datetime import datetime, timedelta

from ashboard.history import HistoryArchive, Minutes
from ashboard.models import MarketSnapshot, MarketUpdate
from ashboard.schedule import MAINLAND, SESSIONS, SHANGHAI
from ashboard.service import MarketService
from ashboard.sources.eastmoney import read_market_flow
from ashboard.sources.eltdx import EltdxSource
from ashboard.sources.overseas import APAC_SYMBOLS
from ashboard.sources.quotes import DOMESTIC_INDEXES, HK_INDEX

MARKETS = {
    "funding": MAINLAND.continuous,
    "index charts": MAINLAND.continuous,
    **{name: SESSIONS[name] for name in ("Hong Kong", *APAC_SYMBOLS)},
}


def deadlines(now: datetime) -> dict[datetime, list[str]]:
    times: dict[datetime, list[str]] = {}
    for name, sessions in MARKETS.items():
        for session in sessions:
            stamp = datetime.combine(now.date(), session.end, SHANGHAI) + timedelta(
                minutes=1
            )
            if stamp <= now:
                stamp += timedelta(days=1)
            while stamp.weekday() >= 5:
                stamp += timedelta(days=1)
            times.setdefault(stamp, []).append(name)
    return times


def finish(
    archive: HistoryArchive, snapshot: MarketSnapshot, name: str, now: datetime
) -> None:
    sessions = MARKETS[name]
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
        if not q.symbol.startswith(("sh", "sz")) and q.feed.status == "closed"
    ]
    archive.record_update(ready, now)
    if now.time() < sessions[-1].end:
        return
    saved = Minutes.read(archive.directory / f"{day}.jsonl")
    if name == "funding":
        if len(saved.funding) >= 240:
            return
        funding = read_market_flow(day, now)
        if funding and funding.points:
            archive.record_update(MarketUpdate(funding=funding), now)
    else:
        if name == "index charts":
            if all(
                len(saved.momentum.get(symbol, {})) >= 240
                for symbol, _, _ in DOMESTIC_INDEXES
            ):
                return
        else:
            symbol = HK_INDEX[1] if name == "Hong Kong" else name
            old = saved.overseas.get(symbol)
            count = sum(
                (datetime.combine(day, s.end) - datetime.combine(day, s.start)).seconds
                // 60
                for s in sessions
            )
            if (
                old
                and len(old.points) >= count
                and old.points[-1].time >= sessions[-1].end.strftime("%H:%M")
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
