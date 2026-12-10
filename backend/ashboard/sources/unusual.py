from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from datetime import date, datetime, time

from eltdx import MacClient
from eltdx.exceptions import EltdxError
from eltdx.mac.models import UnusualItem

from ashboard.models import Anomalies, Anomaly, Direction, Feed
from ashboard.sources.totals import MAINLAND_MARKETS, MARKET_PREFIXES

PAGE_SIZE = 600
MAX_OFFSET = 65_535
UP_WORDS = ("买入", "拉升", "反弹", "跳高", "冲涨", "放量涨", "托盘", "竞价试买")
DOWN_WORDS = ("卖出", "下跌", "回落", "跳水", "冲跌", "放量跌", "压盘")
STOCK_PREFIXES = {0: ("00", "30"), 1: ("60", "68"), 2: ("920", "4", "8")}


def direction_of(label: str) -> Direction:
    if label in ("打开涨停", "封涨停大减"):
        return "down"
    if label in ("打开跌停", "封跌停大减"):
        return "up"
    if "涨跌停(" in label:
        return "up" if "(涨)" in label else "down"
    if "涨停" in label or any(word in label for word in UP_WORDS):
        return "up"
    if "跌停" in label or any(word in label for word in DOWN_WORDS):
        return "down"
    return "neutral"


def to_event(item: UnusualItem, session: date) -> Anomaly | None:
    if item.market not in MARKET_PREFIXES:
        return None
    if item.market != 2 and item.code.startswith("88"):
        kind = "board"
    elif item.code.startswith(STOCK_PREFIXES[item.market]):
        kind = "stock"
    else:
        return None
    symbol = f"{MARKET_PREFIXES[item.market]}{item.code}"
    return Anomaly(
        id=f"{session.isoformat()}:{symbol}:{item.index}:{item.time.isoformat()}",
        symbol=symbol,
        name=item.name if kind == "stock" else item.name or item.code,
        time=item.time.isoformat(),
        kind=kind,
        direction=direction_of(item.desc),
        label=item.desc,
        value=item.value or None,
    )


def tail_offset(client: MacClient, market: int) -> int:
    lower, upper = 0, MAX_OFFSET + 1
    while lower < upper:
        middle = (lower + upper) // 2
        if client.get_unusual(market, start=middle, count=1):
            lower = middle + 1
        else:
            upper = middle
    return max(0, lower - PAGE_SIZE)


@dataclass
class MarketEvents:
    cursor: int = 0
    last: UnusualItem | None = None
    stocks: deque[Anomaly] = field(default_factory=lambda: deque(maxlen=40))
    boards: deque[Anomaly] = field(default_factory=lambda: deque(maxlen=80))


class EventWindow:
    def __init__(self) -> None:
        self.session: date | None = None
        self.markets: dict[int, MarketEvents] = {}

    def _poll_market(
        self, client: MacClient, market: int, session: date
    ) -> MarketEvents:
        state = self.markets.get(market)
        if state is not None and state.last is not None:
            start = state.cursor - 1
            rows = client.get_unusual(market, start=start, count=PAGE_SIZE)
            if rows and rows[0] == state.last:
                rows = rows[1:]
                start += 1
            else:
                state = None

        if state is None:
            start = tail_offset(client, market)
            rows = client.get_unusual(market, start=start, count=PAGE_SIZE)
            state = MarketEvents()
        elif state.last is None:
            start = 0
            rows = client.get_unusual(market, start=start, count=PAGE_SIZE)

        for row in rows:
            event = to_event(row, session)
            if event is not None:
                (state.boards if event.kind == "board" else state.stocks).append(event)
        if rows:
            state.last = rows[-1]
        state.cursor = start + len(rows)
        self.markets[market] = state
        return state

    def read(
        self, client: MacClient, session: date, now: datetime, *, closed: bool
    ) -> Anomalies:
        if session != self.session:
            self.session = session
            self.markets.clear()

        events: list[Anomaly] = []
        available: list[int] = []
        for market in MAINLAND_MARKETS:
            try:
                state = self._poll_market(client, market, session)
            except EltdxError:
                continue
            events.extend(state.stocks)
            events.extend(state.boards)
            available.append(market)
        scopes = "".join(
            MAINLAND_MARKETS[market] for market in (1, 0, 2) if market in available
        )
        status = (
            "unavailable"
            if not available
            else "partial"
            if len(available) < 3
            else "closed"
            if closed
            else "live"
        )
        return Anomalies(
            feed=Feed(
                status=status,
                scope=scopes or None,
                as_of=datetime.combine(
                    session,
                    time.fromisoformat(max(event.time for event in events)),
                    now.tzinfo,
                )
                if events
                else None,
            ),
            items=sorted(
                events, key=lambda event: (event.time, event.id), reverse=True
            ),
        )
