"""State shared by collectors for the duration of the exchange session."""

from collections.abc import Callable
from datetime import datetime

from ashboard.calendar import AUCTION, SHANGHAI, market_schedule
from ashboard.models import Funding, IndexRead, Observation
from ashboard.sources.eastmoney import PendingOrders
from ashboard.sources.market_history import MarketHistory
from ashboard.sources.minute_bars import MinuteBars
from ashboard.sources.unusual import EventWindow


class SessionState:
    def __init__(self) -> None:
        self.history = MarketHistory()
        self.last_funding = Funding()
        self.pending_orders = PendingOrders()
        self.apac_quotes: dict[str, IndexRead] = {}
        self.events = EventWindow()
        self.minute_bars = MinuteBars()

    def dated(
        self, name: str, read: Callable[[], Observation | None]
    ) -> Observation | None:
        """给无日期的采集结果补交易日。采集时段内尚未确认今天的交易日时丢弃结果。"""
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
