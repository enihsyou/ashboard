"""State shared by collectors for the duration of the exchange session."""

import logging
from collections.abc import Callable
from datetime import datetime

from eltdx.ex.models import ExInstrumentBar

from ashboard.calendar import AUCTION, SHANGHAI, continuous_open, market_schedule
from ashboard.models import Funding, IndexRead, Observation
from ashboard.sources.market_history import MarketHistory
from ashboard.sources.minute_bars import MinuteBars
from ashboard.sources.unusual import EventWindow

log = logging.getLogger("uvicorn.error")


class SessionState:
    def __init__(self) -> None:
        self.history = MarketHistory()
        self.logged_open: dict[str, datetime] = {}
        self.last_funding = Funding()
        self.hk_bars: dict[datetime, ExInstrumentBar] = {}
        self.apac_quotes: dict[str, IndexRead] = {}
        self.events = EventWindow()
        self.minute_bars = MinuteBars()

    def dated(
        self, name: str, read: Callable[[], Observation | None]
    ) -> Observation | None:
        now = datetime.now(SHANGHAI)
        update = read()
        if update is None:
            return None
        session, _ = self.history.session_dates()
        if session == now.date() and now.time() < AUCTION.start:
            return None
        if market_schedule(name, now)[0] and session != now.date():
            return None
        if session is not None:
            update.trade_date = session
        return update

    def log_first_minute(self, name: str, stamp: datetime | None) -> None:
        now = datetime.now(SHANGHAI)
        opening = continuous_open(now)
        if (
            stamp
            and stamp > opening
            and now >= opening
            and self.logged_open.get(name) != opening
        ):
            self.logged_open[name] = opening
            log.info(
                "%s 首个分时点 %s，时间 %s，距开盘 %.3f 秒",
                name,
                stamp.strftime("%H:%M"),
                now.isoformat(),
                (now - opening).total_seconds(),
            )
