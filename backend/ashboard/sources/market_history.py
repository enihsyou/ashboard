from datetime import date, datetime, time
from math import isfinite
from threading import Event

from eltdx import TdxClient
from eltdx.models.auction import AuctionSeries

from ashboard.models import Availability, Feed, MarketUpdate, Turnover
from ashboard.schedule import MAINLAND, SHANGHAI, trading_phase
from ashboard.sources.clients import request
from ashboard.sources.minute_bars import MinuteBars
from ashboard.sources.totals import (
    MARKET_INDEXES,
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
        if (
            session == day
            and MAINLAND.auction.start <= now.time() < MAINLAND.morning.start
        ):
            return MarketUpdate(
                trade_date=day.isoformat(),
                previous_trade_date=prior.isoformat() if prior else None,
                phase="preopen",
            )
        bars = request(
            "market minute bars",
            lambda: minute_bars.read(client, count=241),
        )
        if bars and now.time() < MAINLAND.morning.start:
            # The server can send today’s 09:31 placeholder before the auction.
            bars = [bar for bar in bars if bar.time.astimezone(SHANGHAI).date() < day]
        latest = bars[-1].time.astimezone(SHANGHAI).date() if bars else None
        if (
            day not in (latest, session)
            and now.weekday() < 5
            and MAINLAND.auction.start <= now.time() < time(9, 31)
        ):
            # Without an explicit date TDX can return the last trading day's auction.
            auction: AuctionSeries | None = request(
                "opening auction",
                lambda: client.auctions.series(MARKET_INDEXES[0], day),
            )
            if auction and any(
                isfinite(p.price) and p.price > 0 for p in auction.points
            ):
                self.dates = (day, latest)
                self.last_minute = None
                session = day
        if session is not None and (latest is None or latest < session):
            return MarketUpdate(
                trade_date=session.isoformat(),
                previous_trade_date=self.dates[1].isoformat()
                if self.dates[1]
                else None,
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
        last_minute = today[-1].time.astimezone(SHANGHAI)
        previous_date = previous[-1].time.date() if previous else None
        self.last_minute = last_minute
        self.dates = (
            last_minute.date(),
            previous_date or (prior if latest == session else None),
        )
        return MarketUpdate(
            trade_date=last_minute.date().isoformat(),
            previous_trade_date=self.dates[1].isoformat() if self.dates[1] else None,
            phase=trading_phase(now, last_minute),
            breadth_points=breadth_points(today),
            breadth_points_state="ready",
            turnover=Turnover(
                feed=market_feed(now, last_minute), points=turnover_points(today)
            ),
        )
