from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field, replace
from datetime import date, datetime, time
from struct import unpack_from
from typing import cast

from eltdx import MacClient
from eltdx.exceptions import EltdxError
from eltdx.mac.commands import UnusualCmd
from eltdx.mac.models import UnusualItem

from ashboard.models import Anomalies, Anomaly, Direction, Feed
from ashboard.sources.totals import MAINLAND_MARKETS, MARKET_PREFIXES

PAGE_SIZE = 600
MAX_OFFSET = 65_535
UP_WORDS = (
    "买入",
    "拉升",
    "反弹",
    "跳高",
    "冲涨",
    "放量涨",
    "托盘",
    "竞价试买",
    "盘中强势",
)
DOWN_WORDS = ("卖出", "下跌", "回落", "跳水", "冲跌", "放量跌", "压盘", "盘中弱势")
UNUSUAL_LABELS = {0x1D: "急速拉升", 0x1E: "急速下跌"}
STOCK_PREFIXES = {0: ("00", "30"), 1: ("60", "68"), 2: ("920", "4", "8")}


class MarketUnusualCmd(UnusualCmd):
    def parse_response(self, body: bytes) -> list[UnusualItem]:
        rows = super().parse_response(body)
        for index, row in enumerate(rows):
            if row.unusual_type == 0x16:
                # gotdx reads the signed change after the subtype byte in each 32-byte record.
                (change,) = unpack_from("<f", body, 2 + index * 32 + 16)
                rows[index] = replace(
                    row,
                    desc="盘中弱势" if change < 0 else "盘中强势",
                    value=f"{change * 100:.2f}%",
                )
        return rows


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
    unknown_label = f"异动类型{item.unusual_type:#04x}"
    label = item.desc or unknown_label
    if label == unknown_label:
        if item.unusual_type == 0x15:
            label = "竞价异动" if item.time.hour < 12 else "尾盘异动"
        else:
            label = UNUSUAL_LABELS.get(item.unusual_type, label)
    return Anomaly(
        id=f"{session.isoformat()}:{symbol}:{item.index}:{item.time.isoformat()}",
        symbol=symbol,
        name=item.name if kind == "stock" else item.name or item.code,
        time=item.time.isoformat(),
        kind=kind,
        direction=direction_of(label),
        label=label,
        value=item.value or None,
    )


@dataclass
class MarketEvents:
    cursor: int = 0
    last: UnusualItem | None = None
    stocks: deque[Anomaly] = field(default_factory=lambda: deque(maxlen=40))
    boards: list[Anomaly] = field(default_factory=list)


class EventWindow:
    def __init__(self) -> None:
        self.session: date | None = None
        self.markets: dict[int, MarketEvents] = {}

    def _poll_market(
        self, client: MacClient, market: int, session: date
    ) -> MarketEvents:
        state = self.markets.setdefault(market, MarketEvents())
        # Re-read the last row once to detect a server whose event stream has reset.
        start = max(0, state.cursor - 1)
        overlap = 1 if state.last is not None else 0
        while start <= MAX_OFFSET:
            count = min(PAGE_SIZE, MAX_OFFSET + 1 - start)
            rows = cast(
                list[UnusualItem],
                client._execute(MarketUnusualCmd(market, start, count)),
            )
            if overlap and (not rows or rows[0] != state.last):
                state = self.markets[market] = MarketEvents()
                start, overlap = 0, 0
                continue
            for row in rows[overlap:]:
                event = to_event(row, session)
                if event is not None:
                    (state.boards if event.kind == "board" else state.stocks).append(
                        event
                    )
            if rows:
                state.last = rows[-1]
            start += len(rows)
            state.cursor = start
            if len(rows) < count:
                break
            overlap = 0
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
