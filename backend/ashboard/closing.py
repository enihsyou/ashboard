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
from ashboard.history import DaySeriesLog
from ashboard.instruments import APAC_SYMBOLS, DOMESTIC_INDEXES, HK_INDEX, INDEXES
from ashboard.models import FundingSeries, PriceSeries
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


def finish(archive: DaySeriesLog, name: str, now: datetime) -> None:
    market = MARKETS[name]
    if now.time() < market.close:
        return
    day = now.date()
    saved = archive.read(day)
    if name == "funding":
        line = saved.get(name)
        if line and len(line.points) >= market.duration:
            return
        funding = read_market_flow(day, now)
        if funding and funding.points:
            archive.append([FundingSeries(trade_date=day, points=funding.points)])
        return
    keys = (
        DOMESTIC_INDEXES
        if name == "index charts"
        else (HK_INDEX.symbol if name == "Hong Kong" else name,)
    )

    def complete(key: str) -> bool:
        rows = saved.get(key)
        return (
            isinstance(rows, PriceSeries)
            and len(rows.points) >= market.duration
            and rows.points[-1].time >= market.close.strftime("%H:%M")
            and (
                key not in DOMESTIC_INDEXES
                or all(p.momentum is not None for p in rows.points)
            )
        )

    if all(complete(key) for key in keys):
        return
    with closing(EltdxSource()) as source:
        read = source.collectors()[name].read()
    if read:
        archive.append(
            [
                PriceSeries(
                    symbol=q.symbol,
                    trade_date=day,
                    previous_close=q.previous_close,
                    points=q.points,
                )
                for q in read.charts
                if (stamp := (q.chart_feed or q.feed).as_of) and stamp.date() == day
            ]
        )


async def run_closing(market: MarketService) -> None:
    archive = market.archive
    if not archive.directory:
        return
    while True:
        now = datetime.now(SHANGHAI)
        stamp, names = min(deadlines(now).items())
        await asyncio.sleep((stamp - now).total_seconds())
        for name in names:
            try:
                await asyncio.to_thread(finish, archive, name, stamp)
            except Exception:
                logging.getLogger(__name__).exception(
                    "Closing read failed for %s", name
                )
        await market.flush_cache()
