from datetime import date, datetime
from threading import Event

from eltdx import TdxClient

from ashboard.calendar import (
    AUCTION,
    FIRST_BAR,
    MAINLAND_MINUTES,
    SHANGHAI,
    trading_phase,
)
from ashboard.models import Availability, Feed, Observation, Turnover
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
        """阻塞等待首次行情初始化，返回当前及前一交易日，未知日期为 None。"""
        self.loaded.wait()
        return self.dates

    def read(
        self, client: TdxClient, minute_bars: MinuteBars, now: datetime
    ) -> Observation:
        """用带日期的分钟线更新交易日和全市场行情，刷新失败时保留已确认的交易日。"""
        day = now.date()
        session, prior = self.dates
        # Once initialized, the opening amount cannot change before the match.
        if session == day and AUCTION.start <= now.time() < AUCTION.end:
            return Observation(trade_date=day, phase="preopen")
        bars = request(
            "market minute bars",
            lambda: minute_bars.read(client, count=MAINLAND_MINUTES + 1),
            source="tdx",
        )
        if bars and bars[-1].time.date() > day:
            bars = [bar for bar in bars if bar.time.date() <= day]
        latest = bars[-1].time.date() if bars else None
        if session is not None and (latest is None or latest < session):
            return Observation(
                trade_date=session,
                previous_trade_date=prior,
                phase=trading_phase(now, self.last_minute),
            )
        if not bars:
            self.empty_status = "unavailable" if bars is None else "closed"
            return Observation(
                phase=trading_phase(now, self.last_minute),
                breadth_state="failed" if bars is None else "ready",
                turnover=Turnover(feed=Feed(state=self.empty_status)),
            )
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
        first = len(today) == 1 and stamp.strftime("%H:%M") == FIRST_BAR
        bar = today[0]
        amounts = [] if first and not bar.amount else today
        counts = [] if first and not (bar.up_count or bar.down_count) else today
        self.last_minute = stamp if amounts else None
        update = Observation(
            trade_date=stamp.date(),
            previous_trade_date=previous_date,
            phase=trading_phase(now, self.last_minute),
        )
        if counts:
            update.breadth_points = breadth_points(counts)
            update.breadth_state = "ready"
        if amounts:
            observed = min(stamp, now.replace(second=0, microsecond=0))
            update.turnover = Turnover(
                feed=market_feed(now, observed), points=turnover_points(amounts)
            )
        return update
