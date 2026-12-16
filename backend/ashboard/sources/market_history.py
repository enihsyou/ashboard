from datetime import date, datetime, time
from threading import Event

from eltdx import TdxClient

from ashboard.models import Availability, Feed, MarketUpdate, Turnover
from ashboard.schedule import MAINLAND, SHANGHAI, trading_phase
from ashboard.sources.clients import request
from ashboard.sources.minute_bars import MinuteBars
from ashboard.sources.totals import (
    breadth_points,
    latest_session,
    market_feed,
    turnover_points,
)


class MarketHistory:
    """Dated observations establish the trading session for undated feeds."""

    def __init__(self) -> None:
        self.dates: tuple[date | None, date | None] = (None, None)
        self.last_minute: datetime | None = None
        self.empty_status: Availability | None = None
        self.loaded = Event()

    def session_dates(self) -> tuple[date | None, date | None]:
        self.loaded.wait()
        return self.dates

    def read(
        self, client: TdxClient, minute_bars: MinuteBars, now: datetime
    ) -> MarketUpdate:
        day = now.date()
        session, prior = self.dates
        # Once initialized, the opening amount cannot change before the match.
        if (
            session == day
            and MAINLAND.auction.start <= now.time() < MAINLAND.auction.end
        ):
            return MarketUpdate(trade_date=day.isoformat(), phase="preopen")
        bars = request(
            "market minute bars",
            lambda: minute_bars.read(client, count=241),
        )
        if bars and bars[-1].time.date() > day:
            bars = [bar for bar in bars if bar.time.date() <= day]
        latest = bars[-1].time.date() if bars else None
        if session is not None and (latest is None or latest < session):
            return MarketUpdate(
                trade_date=session.isoformat(),
                previous_trade_date=prior.isoformat() if prior else None,
                phase=trading_phase(now, self.last_minute),
            )
        if not bars:
            update = MarketUpdate(
                phase=trading_phase(now, self.last_minute),
                breadth_points_state="failed" if bars is None else "ready",
            )
            self.empty_status = "unavailable" if bars is None else "closed"
            update.turnover = Turnover(feed=Feed(status=self.empty_status))
            return update
        today, previous = latest_session(bars)
        stamp = today[-1].time.astimezone(SHANGHAI)
        previous_date = (
            previous[-1].time.date()
            if previous
            else (prior if latest == session else session)
        )
        self.dates = stamp.date(), previous_date

        # TDX initializes the 09:31 bar with yesterday’s close before the auction.
        # Its date is authoritative even while the amount and counts are empty.
        first = len(today) == 1 and stamp.time() == time(9, 31)
        bar = today[0]
        amounts = [] if first and not bar.amount else today
        counts = [] if first and not (bar.up_count or bar.down_count) else today
        self.last_minute = stamp if amounts else None
        update = MarketUpdate(
            trade_date=stamp.date().isoformat(),
            previous_trade_date=previous_date.isoformat() if previous_date else None,
            phase=trading_phase(now, self.last_minute),
        )
        if counts:
            update.breadth_points = breadth_points(counts)
            update.breadth_points_state = "ready"
        if amounts:
            observed = min(stamp, now.replace(second=0, microsecond=0))
            update.turnover = Turnover(
                feed=market_feed(now, observed), points=turnover_points(amounts)
            )
        return update
