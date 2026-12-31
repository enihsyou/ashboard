import logging
from bisect import bisect_left
from collections import deque
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, datetime, time, tzinfo
from itertools import groupby, islice
from re import fullmatch
from struct import unpack_from
from typing import cast

from eltdx import MacClient
from eltdx.exceptions import EltdxError
from eltdx.mac.commands import UnusualCmd
from eltdx.mac.models import UnusualItem

from ashboard import metrics
from ashboard.calendar import AFTERNOON, MAINLAND
from ashboard.constants import MINUTE
from ashboard.instruments import MAINLAND_MARKETS, MARKET_PREFIXES, STOCK_SYMBOL
from ashboard.models import Anomalies, Anomaly, Direction, Feed, LimitWave
from ashboard.sources.clients import record_mac_read

LIMIT_WAVE_WINDOW = MINUTE
LIMIT_WAVE_COUNT = 10

log = logging.getLogger(__name__)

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
DOWN_WORDS = (
    "卖出",
    "下跌",
    "回落",
    "跳水",
    "冲跌",
    "放量跌",
    "压盘",
    "打压",
    "盘中弱势",
)
AUCTION_ACTIONS = {0x01: "对倒", 0x02: "拉升", 0x03: "打压"}
KNOWN_LIMIT_SUBTYPES = frozenset({0x01, 0x02, 0x04, 0x05})
UNKNOWN_LOG_LIMIT = 2000
_logged_unknown: set[tuple[int, str, time, int, bytes]] = set()


def _is_unknown_unusual(item: UnusualItem, payload: bytes) -> bool:
    if item.unusual_type == 0x14:
        return len(payload) < 10 or payload[1] not in KNOWN_LIMIT_SUBTYPES
    if item.unusual_type == 0x15:
        return len(payload) < 9 or payload[0] not in AUCTION_ACTIONS
    if item.unusual_type in (0x10, 0x16, 0x1D, 0x1E):
        return False
    return not item.desc or item.desc.startswith("异动类型")


def _log_unknown_unusual(
    item: UnusualItem, payload: bytes, label: str, value: str
) -> None:
    key = (item.market, item.code, item.time, item.unusual_type, payload)
    if key in _logged_unknown:
        return
    if len(_logged_unknown) >= UNKNOWN_LOG_LIMIT:
        _logged_unknown.clear()
    _logged_unknown.add(key)
    log.warning(
        "unknown unusual market=%s code=%s name=%s time=%s index=%s type=%#04x label=%s value=%s payload=%s",
        item.market,
        item.code,
        item.name,
        item.time.isoformat(),
        item.index,
        item.unusual_type,
        label,
        value,
        payload.hex(),
    )


def describe_unusual(item: UnusualItem, body: bytes, offset: int) -> tuple[str, str]:
    """补足 eltdx 未解析或解析有误的类型，offset 指向类型负载。"""
    # gotdx proto/get_unusual.go @ c01a48c3d3da60c1242b8a6ef86c72e018ac5483
    match item.unusual_type:
        case 0x10:
            third, fourth = unpack_from("<ff", body, offset + 5)
            return item.desc, f"{fourth:.2f}/{third:.2f}"
        case 0x15:
            subtype, change, amount = unpack_from("<Bff", body, offset)
            phase = "竞价" if item.time < AFTERNOON.start else "尾盘"
            action = AUCTION_ACTIONS.get(subtype, "异动")
            return f"{phase}{action}", f"{change * 100:.2f}%/{amount:.2f}"
        case 0x16 | 0x1D | 0x1E:
            (change,) = unpack_from("<f", body, offset + 1)
            if item.unusual_type == 0x16:
                label = "盘中弱势" if change < 0 else "盘中强势"
            else:
                label = "急速拉升" if item.unusual_type == 0x1D else "急速下跌"
            return label, f"{change * 100:.2f}%"
        case _:
            return item.desc or f"异动类型{item.unusual_type:#04x}", item.value


class MarketUnusualCmd(UnusualCmd):
    def parse_response(self, body: bytes) -> list[UnusualItem]:
        rows = super().parse_response(body)
        # Two bytes for the count, then 32 bytes per row with the payload at byte 15.
        for index, row in enumerate(rows):
            offset = 2 + index * 32 + 15
            payload = body[offset : offset + 13]
            label, value = describe_unusual(row, body, offset)
            if _is_unknown_unusual(row, payload):
                _log_unknown_unusual(row, payload, label, value)
            if (label, value) != (row.desc, row.value):
                rows[index] = replace(row, desc=label, value=value)
        return rows


def direction_of(label: str) -> Direction:
    if label in ("打开涨停", "封涨大减"):
        return "down"
    if label in ("打开跌停", "封跌大减"):
        return "up"
    if "涨跌停(" in label:
        return "up" if "(涨)" in label else "down"
    if "涨停" in label or any(word in label for word in UP_WORDS):
        return "up"
    if "跌停" in label or any(word in label for word in DOWN_WORDS):
        return "down"
    return "neutral"


def to_event(item: UnusualItem, session: date) -> Anomaly | None:
    if item.market not in MAINLAND_MARKETS:
        return None
    symbol = f"{MARKET_PREFIXES[item.market]}{item.code}"
    if item.code.startswith("88"):
        kind = "board"
    elif fullmatch(STOCK_SYMBOL, symbol):
        kind = "stock"
    else:
        return None
    return Anomaly(
        id=f"{session}:{symbol}:{item.time.isoformat()}:{item.desc}",
        symbol=symbol,
        name=item.name if kind == "stock" else item.name or item.code,
        time=item.time.isoformat(),
        kind=kind,
        direction=direction_of(item.desc),
        label=item.desc,
        value=item.value or None,
    )


@dataclass
class MarketEvents:
    cursor: int = 0
    last: UnusualItem | None = None
    last_host: str | None = None
    stocks: deque[tuple[int, Anomaly]] = field(
        default_factory=lambda: deque(maxlen=HISTORY_PAGE_SIZE)
    )


def read_rows(
    client: MacClient, market: int, start: int, count: int
) -> list[UnusualItem]:
    return cast(
        list[UnusualItem], client._execute(MarketUnusualCmd(market, start, count))
    )


def _read(
    client: MacClient, market: int, start: int, count: int, purpose: metrics.AnomalyRead
) -> list[UnusualItem]:
    rows = read_rows(client, market, start, count)
    record_mac_read(client, market)
    metrics.anomaly_read(market, purpose, len(rows))
    return rows


def stock_events(
    rows: Sequence[UnusualItem],
    start: int,
    session: date,
    *,
    newest_first: bool = False,
) -> Iterator[tuple[int, Anomaly]]:
    indexes = range(len(rows))
    for index in reversed(indexes) if newest_first else indexes:
        event = to_event(rows[index], session)
        if event is not None and event.kind == "stock":
            yield start + index, event


def stock_page(
    client: MacClient,
    market: int,
    end: int,
    session: date,
    *,
    tail: Sequence[UnusualItem] = (),
) -> list[tuple[int, Anomaly]]:
    # On initial load the final block is already available from the cursor search.
    stocks = list(
        islice(stock_events(tail, end, session, newest_first=True), HISTORY_PAGE_SIZE)
    )
    while end and len(stocks) < HISTORY_PAGE_SIZE:
        start = max(0, end - HISTORY_PAGE_SIZE * 2)
        rows = _read(client, market, start, end - start, "history")
        events = stock_events(rows, start, session, newest_first=True)
        stocks.extend(islice(events, HISTORY_PAGE_SIZE - len(stocks)))
        end = start
    return stocks


def merge_pages(
    session: date, pages: dict[int, list[tuple[int, Anomaly]]]
) -> Anomalies:
    """按时间倒序合并两市异动，各市场游标只越过本页实际返回的事件。"""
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
        trade_date=session,
        items=[event for _, _, _, event in merged],
        history_cursor=cursor if any(offsets.values()) else None,
    )


def read_stock_history(
    client: MacClient, session: date, offsets: tuple[int, ...]
) -> Anomalies:
    """按 MAINLAND_MARKETS 的顺序传入两市偏移量，向前翻取股票异动。"""
    return merge_pages(
        session,
        {
            market: stock_page(client, market, end, session)
            for market, end in zip(MAINLAND_MARKETS, offsets, strict=True)
        },
    )


def latest_event_time(
    page: Anomalies, session: date, zone: tzinfo | None
) -> datetime | None:
    if not page.items:
        return None
    return datetime.combine(session, time.fromisoformat(page.items[0].time), zone)


class LimitWaves:
    """Count distinct stocks in each direction before pagination or user filters."""

    def __init__(self) -> None:
        self._upper: dict[str, datetime] = {}
        self._lower: dict[str, datetime] = {}

    def detect(
        self, fresh: list[Anomaly], session: date, now: datetime
    ) -> list[LimitWave]:
        """按方向滚动统计打开涨跌停的不同股票，首次跨过阈值时触发。"""
        relevant = [item for item in fresh if item.label in ("打开涨停", "打开跌停")]
        relevant.sort(key=lambda item: item.time)
        result = []
        for clock, rows in groupby(relevant, key=lambda item: item.time):
            at = datetime.combine(session, time.fromisoformat(clock), now.tzinfo)
            if (
                not MAINLAND.contains_minute(at)
                or not now - LIMIT_WAVE_WINDOW < at <= now + LIMIT_WAVE_WINDOW
            ):
                continue
            upper, lower = set(), set()
            for item in rows:
                (upper if item.label == "打开涨停" else lower).add(item.symbol)
            if self._crossed(self._upper, upper, at):
                result.append(LimitWave(label="炸板潮", at=at, count=len(self._upper)))
            if self._crossed(self._lower, lower, at):
                result.append(LimitWave(label="翘板潮", at=at, count=len(self._lower)))
        return result

    @staticmethod
    def _crossed(latest: dict[str, datetime], symbols: set[str], at: datetime) -> bool:
        if not symbols:
            return False
        end = max(at, max(latest.values(), default=at))
        cutoff = end - LIMIT_WAVE_WINDOW
        for symbol in [s for s, stamp in latest.items() if stamp <= cutoff]:
            del latest[symbol]
        before = len(latest)
        if at > cutoff:
            for symbol in symbols:
                latest[symbol] = max(at, latest.get(symbol, at))
        return before < LIMIT_WAVE_COUNT <= len(latest)


def _reset_reason(last: UnusualItem, rows: list[UnusualItem]) -> metrics.AnomalyReset:
    """按异动 ID 的字段区分同一事件被修订和原位置已换成其他事件。"""
    if not rows:
        return "empty"
    first = rows[0]
    if (first.market, first.code, first.time, first.desc) == (
        last.market,
        last.code,
        last.time,
        last.desc,
    ):
        return "revised"
    return "different"


class EventWindow:
    def __init__(self) -> None:
        self.session: date | None = None
        self.waves = LimitWaves()
        self.markets: dict[int, MarketEvents] = {}

    def _latest_market(
        self, client: MacClient, market: int, session: date
    ) -> MarketEvents:
        # Offsets are oldest first. Seek the final block with one-record probes.
        blocks = range(0, MAX_OFFSET + 1, PAGE_SIZE)
        boundary = bisect_left(
            blocks, True, key=lambda start: not _read(client, market, start, 1, "probe")
        )
        state = MarketEvents()
        if boundary:
            start = blocks[boundary - 1]
            rows = _read(
                client, market, start, min(PAGE_SIZE, MAX_OFFSET + 1 - start), "tail"
            )
            if rows:
                state.last = rows[-1]
                state.last_host = client.host
                state.cursor = start + len(rows)
                state.stocks.extend(
                    reversed(stock_page(client, market, start, session, tail=rows))
                )
        self.markets[market] = state
        return state

    def _poll_market(
        self, client: MacClient, market: int, session: date, fresh: list[Anomaly]
    ) -> MarketEvents:
        state = self.markets.get(market)
        if state is None:
            return self._latest_market(client, market, session)
        # Re-read the last row once to detect a server whose event stream has reset.
        start = max(0, state.cursor - 1)
        last = state.last
        purpose: metrics.AnomalyRead = "poll"
        while start <= MAX_OFFSET:
            count = min(PAGE_SIZE, MAX_OFFSET + 1 - start)
            rows = _read(client, market, start, count, purpose)
            if last is not None:
                # A transport retry can change the host during the read.
                matched = bool(rows) and rows[0] == last
                metrics.anomaly_overlap(
                    market,
                    changed=state.last_host != client.host,
                    matched=matched,
                )
                if not matched:
                    metrics.anomaly_reset(market, _reset_reason(last, rows))
                    return self._latest_market(client, market, session)
            overlap = int(last is not None)
            for offset, event in stock_events(rows[overlap:], start + overlap, session):
                state.stocks.append((offset, event))
                fresh.append(event)
            if rows:
                state.last = rows[-1]
                state.last_host = client.host
            start += len(rows)
            state.cursor = start
            metrics.anomaly_appended(market, len(rows) - overlap)
            if len(rows) < count:
                break
            last = None
            purpose = "page"
        return state

    def read(
        self, client: MacClient, session: date, now: datetime, *, closed: bool
    ) -> tuple[Anomalies, list[Anomaly], list[LimitWave]]:
        """更新两市异动窗口，分别返回展示页、未落入该页的新异动和集中开板事件。"""
        if session != self.session:
            self.session = session
            self.markets.clear()
            self.waves = LimitWaves()

        pages: dict[int, list[tuple[int, Anomaly]]] = {}
        fresh: list[Anomaly] = []
        for market in MAINLAND_MARKETS:
            try:
                state = self._poll_market(client, market, session, fresh)
            except EltdxError as error:
                log.warning(
                    "eltdx anomalies market=%s date=%s failed: %s",
                    MAINLAND_MARKETS[market],
                    session,
                    error,
                )
                continue
            metrics.anomaly_cursor(market, state.cursor)
            pages[market] = list(reversed(state.stocks))
        status = (
            "unavailable"
            if not pages
            else "partial"
            if len(pages) < len(MAINLAND_MARKETS)
            else "closed"
            if closed
            else "live"
        )
        page = merge_pages(session, pages)
        # Keep pagination and quote lookups bounded even during a burst of new alerts.
        visible = {item.id for item in page.items}
        alerts = sorted(
            (item for item in fresh if item.id not in visible),
            key=lambda item: item.time,
            reverse=True,
        )
        page.feed = Feed(
            state=status,
            as_of=latest_event_time(page, session, now.tzinfo),
        )
        waves = [] if closed else self.waves.detect(fresh, session, now)
        return page, alerts, waves
