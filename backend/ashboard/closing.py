"""One final read per market, independent of the dashboard subscription."""

import asyncio
import logging
from contextlib import closing
from datetime import datetime

from ashboard.calendar import (
    DAY,
    OPENING_TIME,
    SETTLEMENT_DELAY,
    SHANGHAI,
    feed_key,
    hours,
    next_weekday,
)
from ashboard.history import DaySeriesLog, complete_session
from ashboard.instruments import APAC_SYMBOLS, DOMESTIC_INDEXES, index_series
from ashboard.metrics import upstream_op
from ashboard.models import FundingSeries, IndexPriceSeries, OverseasPriceSeries
from ashboard.scheduler import collector_op
from ashboard.service import MarketService
from ashboard.sources.eastmoney import read_dashboard_flow
from ashboard.sources.eltdx import EltdxSource

DEADLINE_RECHECK_INTERVAL = 60  # Seconds.
MARKETS = ("funding", "index charts", *APAC_SYMBOLS)


def deadlines(now: datetime) -> dict[datetime, list[str]]:
    """按北京时间列出各市场接下来各场结束并等待结算后的任务。"""
    times: dict[datetime, list[str]] = {}
    for name in MARKETS:
        day = next_weekday(now.date())
        while True:
            market = hours(feed_key(name), day)
            if market:
                stamps = [
                    datetime.combine(day, session.end, SHANGHAI) + SETTLEMENT_DELAY
                    for session in market.continuous
                ]
                if stamps[-1] > now:
                    for stamp in stamps:
                        if stamp > now:
                            times.setdefault(stamp, []).append(name)
                    break
            day = next_weekday(day + DAY)
    return times


def finish(archive: DaySeriesLog, name: str, now: datetime) -> None:
    """收盘后补采当日不完整的归档。会同步访问上游，应在工作线程调用。"""
    market = hours(feed_key(name), now.date())
    if market is None or now.time() < market.close:
        return
    day = now.date()
    saved = archive.read(day)
    if name == "funding":
        line = saved.get(name)
        if line and len(line.points) >= market.duration:
            return
        with upstream_op("funding"):
            funding = read_dashboard_flow(day, now)
        if funding and funding.points:
            archive.append([FundingSeries(trade_date=day, points=funding.points)])
        return
    keys = DOMESTIC_INDEXES if name == "index charts" else (name,)

    def complete(key: str) -> bool:
        rows = saved.get(key)
        if isinstance(rows, IndexPriceSeries):
            return complete_session(rows) and all(
                p.momentum is not None for p in rows.points if p.time != OPENING_TIME
            )
        return (
            isinstance(rows, OverseasPriceSeries)
            and len(rows.points) >= market.duration
            and rows.points[-1].time >= market.close.strftime("%H:%M")
        )

    if all(complete(key) for key in keys):
        return
    with upstream_op(collector_op(name)), closing(EltdxSource()) as source:
        read = source.collectors()[name].read()
    if read:
        archive.append(
            [
                index_series(q, day)
                for q in read.charts
                if (stamp := (q.chart_feed or q.quote.feed).as_of)
                and stamp.date() == day
            ]
        )


async def run_closing(market: MarketService) -> None:
    archive = market.archive
    if not archive.directory:
        return
    while True:
        now = datetime.now(SHANGHAI)
        stamp, names = min(deadlines(now).items())
        # A first intraday response can move the next close while we are asleep.
        delay = (stamp - now).total_seconds()
        if delay > DEADLINE_RECHECK_INTERVAL:
            await asyncio.sleep(DEADLINE_RECHECK_INTERVAL)
            continue
        await asyncio.sleep(delay)
        for name in names:
            try:
                await asyncio.to_thread(finish, archive, name, stamp)
            except Exception:
                logging.getLogger(__name__).exception(
                    "Closing read failed for %s", name
                )
        await market.flush_cache()
