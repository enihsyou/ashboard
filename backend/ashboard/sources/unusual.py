from __future__ import annotations

from bisect import bisect_left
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
HISTORY_PAGE_SIZE = 24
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
    stocks: deque[tuple[int, Anomaly]] = field(
        default_factory=lambda: deque(maxlen=HISTORY_PAGE_SIZE)
    )


def read_rows(
    client: MacClient, market: int, start: int, count: int
) -> list[UnusualItem]:
    return cast(
        list[UnusualItem], client._execute(MarketUnusualCmd(market, start, count))
    )


def stock_page(
    client: MacClient, market: int, end: int, session: date
) -> list[tuple[int, Anomaly]]:
    stocks = []
    while end and len(stocks) < HISTORY_PAGE_SIZE:
        start = max(0, end - HISTORY_PAGE_SIZE * 2)
        rows = read_rows(client, market, start, end - start)
        for index in range(len(rows) - 1, -1, -1):
            event = to_event(rows[index], session)
            if event is not None and event.kind == "stock":
                stocks.append((start + index, event))
                if len(stocks) == HISTORY_PAGE_SIZE:
                    break
        end = start
    return stocks


def merge_pages(
    session: date, pages: dict[int, list[tuple[int, Anomaly]]]
) -> Anomalies:
    # Only advance a market's cursor past events actually sent in this page.
    merged = sorted(
        (
            (event.time, market, offset, event)
            for market, rows in pages.items()
            for offset, event in rows
        ),
        key=lambda row: row[:3],
        reverse=True,
    )[:HISTORY_PAGE_SIZE]
    offsets = {market: rows[0][0] + 1 if rows else 0 for market, rows in pages.items()}
    for _, market, offset, _ in merged:
        offsets[market] = offset
    for market, rows in pages.items():
        if 0 < len(rows) < HISTORY_PAGE_SIZE and offsets[market] == rows[-1][0]:
            offsets[market] = 0
    cursor = ",".join(str(offsets.get(market, 0)) for market in MAINLAND_MARKETS)
    return Anomalies(
        trade_date=session.isoformat(),
        items=[event for _, _, _, event in merged],
        history_cursor=cursor if any(offsets.values()) else None,
    )


def read_stock_history(
    client: MacClient, session: date, offsets: tuple[int, ...]
) -> Anomalies:
    return merge_pages(
        session,
        {
            market: stock_page(client, market, end, session)
            for market, end in zip(MAINLAND_MARKETS, offsets, strict=True)
        },
    )


class EventWindow:
    def __init__(self) -> None:
        self.session: date | None = None
        self.markets: dict[int, MarketEvents] = {}

    def _latest_market(
        self, client: MacClient, market: int, session: date
    ) -> MarketEvents:
        # Offsets are oldest first. Seek the final block with one-record probes.
        blocks = range(0, MAX_OFFSET + 1, PAGE_SIZE)
        boundary = bisect_left(
            blocks, True, key=lambda start: not read_rows(client, market, start, 1)
        )
        state = MarketEvents()
        if boundary:
            start = blocks[boundary - 1]
            rows = read_rows(
                client, market, start, min(PAGE_SIZE, MAX_OFFSET + 1 - start)
            )
            if rows:
                state.last = rows[-1]
                state.cursor = start + len(rows)
                state.stocks.extend(
                    reversed(stock_page(client, market, state.cursor, session))
                )
        self.markets[market] = state
        return state

    def _poll_market(
        self, client: MacClient, market: int, session: date
    ) -> MarketEvents:
        state = self.markets.get(market)
        if state is None:
            return self._latest_market(client, market, session)
        # Re-read the last row once to detect a server whose event stream has reset.
        start = max(0, state.cursor - 1)
        overlap = 1 if state.last is not None else 0
        while start <= MAX_OFFSET:
            count = min(PAGE_SIZE, MAX_OFFSET + 1 - start)
            rows = read_rows(client, market, start, count)
            if overlap and (not rows or rows[0] != state.last):
                return self._latest_market(client, market, session)
            for offset, row in enumerate(rows[overlap:], start=start + overlap):
                event = to_event(row, session)
                if event is not None and event.kind == "stock":
                    state.stocks.append((offset, event))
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

        pages: dict[int, list[tuple[int, Anomaly]]] = {}
        available: list[int] = []
        for market in MAINLAND_MARKETS:
            try:
                state = self._poll_market(client, market, session)
            except EltdxError:
                continue
            pages[market] = list(reversed(state.stocks))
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
        page = merge_pages(session, pages)
        page.feed = Feed(
            status=status,
            scope=scopes or None,
            as_of=datetime.combine(
                session,
                time.fromisoformat(page.items[0].time),
                now.tzinfo,
            )
            if page.items
            else None,
        )
        return page
