from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncGenerator, Callable
from contextlib import aclosing
from datetime import datetime
from functools import partial
from time import monotonic

from eltdx.ex.models import ExInstrumentBar
from eltdx.mac.bitmap import FieldBit

from ashboard.calendar import (
    AUCTION,
    SHANGHAI,
    continuous_open,
    market_schedule,
    trading_phase,
)
from ashboard.constants import (
    ANOMALY_INTERVAL,
    FUNDING_INTERVAL,
    MAINLAND_INTERVAL,
    MINUTE,
    OVERSEAS_INTERVAL,
)
from ashboard.history import DaySeriesLog
from ashboard.instruments import (
    APAC_SYMBOLS,
    DOMESTIC_INDEXES,
    INDEXES,
    MARKET_PREFIXES,
)
from ashboard.models import (
    Anomalies,
    BreadthCounts,
    Feed,
    Funding,
    IndexFunding,
    IndexRead,
    Observation,
)
from ashboard.scheduler import Collector
from ashboard.sources.anomaly_quotes import (
    anomaly_stock_names,
    stock_quotes,
)
from ashboard.sources.clients import MarketPools, finite_metric, request
from ashboard.sources.eastmoney import read_market_flow
from ashboard.sources.live_quotes import live_quotes, quote_from_refresh
from ashboard.sources.market_history import MarketHistory
from ashboard.sources.minute_bars import MinuteBars
from ashboard.sources.overseas import read_apac_quote, read_hang_seng_tech
from ashboard.sources.queries import MarketQueries
from ashboard.sources.quotes import (
    domestic_charts,
    domestic_quotes,
    hang_seng_tech,
    index_code,
)
from ashboard.sources.rankings import ranking
from ashboard.sources.totals import (
    BREADTH_INDEXES,
    LIMIT_INDEXES,
    market_feed,
)
from ashboard.sources.unusual import EventWindow

log = logging.getLogger("uvicorn.error")
source_log = logging.getLogger(__name__)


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


class EltdxSource:
    def __init__(
        self, *, archive: DaySeriesLog | None = None, pools: MarketPools | None = None
    ) -> None:
        self.pools = pools or MarketPools()
        self.session = SessionState()
        self.queries = MarketQueries(self.pools, archive)

    def collectors(self) -> dict[str, Collector]:
        return {
            "index quotes": Collector(
                MAINLAND_INTERVAL,
                partial(self.session.dated, "index quotes", self._index_quotes),
                stream=self.stream_index_quotes,
            ),
            "breadth counts": Collector(
                MAINLAND_INTERVAL,
                partial(self.session.dated, "breadth counts", self._breadth_counts),
            ),
            "market history": Collector(MAINLAND_INTERVAL, self._market_history),
            "index charts": Collector(MAINLAND_INTERVAL, self._index_charts),
            "index funding": Collector(
                MAINLAND_INTERVAL,
                partial(self.session.dated, "index funding", self._index_funding),
            ),
            "Hong Kong": Collector(OVERSEAS_INTERVAL, self._hong_kong),
            "rankings": Collector(MAINLAND_INTERVAL, self._rankings),
            "anomalies": Collector(ANOMALY_INTERVAL, self._anomalies),
            "funding": Collector(FUNDING_INTERVAL, self._funding),
            **{
                symbol: Collector(OVERSEAS_INTERVAL, partial(self._apac, symbol))
                for symbol in APAC_SYMBOLS
            },
        }

    def preconnect(self, name: str) -> None:
        started = monotonic()
        if name != "index funding":
            with self.pools.tdx.borrow(name) as client:
                client.connect()
        if name in {"index funding", "index charts"}:
            with self.pools.mac.borrow(name) as mac:
                mac.ensure_connected()
        log.info(
            "%s 预连接完成，时间 %s，耗时 %.3f 秒",
            name,
            datetime.now(SHANGHAI).isoformat(),
            monotonic() - started,
        )

    def release_client(self, name: str) -> None:
        self.pools.release(name)

    def close(self) -> None:
        self.pools.release()

    def _index_quotes(self) -> Observation | None:
        now = datetime.now(SHANGHAI)
        # The snapshot exposes a raw time without a documented encoding or date.
        with self.pools.tdx.borrow("index quotes") as client:
            quotes = domestic_quotes(
                client,
                market_feed(now),
            )
        if not quotes:
            source_log.warning(
                "eltdx returned no index quotes for %s", DOMESTIC_INDEXES
            )
            return None
        update = Observation(quotes=quotes)
        update.failed = len(quotes) < len(DOMESTIC_INDEXES) or any(
            quote.price is None for quote in quotes
        )
        return update

    async def stream_index_quotes(
        self, stop: asyncio.Event, deadline: float
    ) -> AsyncGenerator[Observation | None, None]:
        started = monotonic()
        now = datetime.now(SHANGHAI)
        opening = continuous_open(now)
        baseline: dict[str, float] = {}
        activated = changed = False
        log.info("指数订阅开始，时间 %s", now.isoformat())
        async with aclosing(
            live_quotes(DOMESTIC_INDEXES, deadline, stop=stop)
        ) as updates:
            async for records in updates:
                now = datetime.now(SHANGHAI)
                if not activated:
                    log.info(
                        "指数订阅激活，时间 %s，耗时 %.3f 秒",
                        now.isoformat(),
                        monotonic() - started,
                    )
                    activated = True
                if not changed:
                    for row in records:
                        old = baseline.get(row.full_code)
                        baseline[row.full_code] = row.last_price
                        if now >= opening and old is not None and old != row.last_price:
                            log.info(
                                "指数首次变价 %s，时间 %s，距开盘 %.3f 秒",
                                row.full_code,
                                now.isoformat(),
                                (now - opening).total_seconds(),
                            )
                            changed = True
                            break
                if now < opening or self.session.history.dates[0] not in (
                    None,
                    now.date(),
                ):
                    yield None
                    continue
                feed = market_feed(now)
                quotes = [
                    quote_from_refresh(row, INDEXES[row.full_code], feed)
                    for row in records
                ]
                yield Observation(quotes=quotes) if quotes else None

    def _index_funding(self) -> Observation:
        fields = [FieldBit.MAIN_NET_AMOUNT, FieldBit.MAIN_BUY_NET_AMOUNT]
        codes = [index_code(symbol) for symbol in DOMESTIC_INDEXES]
        with self.pools.mac.borrow("index funding") as client:
            quotes = request(
                "index funding",
                lambda: client.get_stock_quotes(codes, fields=fields),
            )
        if not quotes:
            return Observation(index_funding={})
        return Observation(
            index_funding={
                MARKET_PREFIXES[row.market] + row.code: IndexFunding(
                    main_net=finite_metric(
                        row.code,
                        FieldBit.MAIN_NET_AMOUNT.field_name,
                        row.fields.get(FieldBit.MAIN_NET_AMOUNT.field_name),
                    ),
                    main_buy_net=finite_metric(
                        row.code,
                        FieldBit.MAIN_BUY_NET_AMOUNT.field_name,
                        row.fields.get(FieldBit.MAIN_BUY_NET_AMOUNT.field_name),
                    ),
                )
                for row in quotes
            }
        )

    def _breadth_counts(self) -> Observation | None:
        # TDX encodes advances, declines and unchanged counts in last/open/low.
        with self.pools.tdx.borrow("breadth counts") as client:
            rows = request(
                "market statistics",
                lambda: client.quotes.legacy([*BREADTH_INDEXES, *LIMIT_INDEXES]),
            )
        quotes = {"sh" + row.code: row for row in rows or []}
        if not all(key in quotes and quotes[key].high_price for key in BREADTH_INDEXES):
            source_log.warning(
                "eltdx incomplete breadth counts for %s, received %s",
                BREADTH_INDEXES,
                list(quotes),
            )
            return None
        boards = [quotes[key] for key in BREADTH_INDEXES]
        up = round(sum(row.last_price for row in boards))
        down = round(sum(row.open_price for row in boards))
        flat = round(sum(row.low_price for row in boards))
        limit_up = limit_down = None
        if all(key in quotes for key in LIMIT_INDEXES):
            limit_up = sum(round(quotes[key].last_price) for key in LIMIT_INDEXES)
            limit_down = sum(round(quotes[key].open_price) for key in LIMIT_INDEXES)
        if min(up, down, flat) < 0 or not (up or down or flat):
            source_log.warning(
                "eltdx invalid breadth up=%d down=%d flat=%d", up, down, flat
            )
            return None
        return Observation(
            breadth=BreadthCounts(
                feed=market_feed(datetime.now(SHANGHAI)),
                up=up,
                down=down,
                flat=flat,
                limit_up=limit_up,
                limit_down=limit_down,
            )
        )

    def _market_history(self) -> Observation:
        try:
            with self.pools.tdx.borrow("market history") as client:
                update = self.session.history.read(
                    client, self.session.minute_bars, datetime.now(SHANGHAI)
                )
            self.session.log_first_minute(
                "涨跌家数和成交额", self.session.history.last_minute
            )
            return update
        finally:
            self.session.history.loaded.set()

    def _index_charts(self) -> Observation | None:
        now = datetime.now(SHANGHAI)
        with (
            self.pools.tdx.borrow("index charts") as client,
            self.pools.mac.borrow("index charts") as mac,
        ):
            charts = domestic_charts(client, mac, now, self.session.minute_bars)
        for chart in charts:
            if chart.chart_feed:
                self.session.log_first_minute(chart.name, chart.chart_feed.as_of)
        return Observation(charts=charts) if charts else None

    def _hong_kong(self) -> Observation:
        def fallback() -> IndexRead:
            with self.pools.external.borrow("Hong Kong") as client:
                quote = hang_seng_tech(client, self.session.hk_bars)
                if quote.chart_state == "failed":
                    self.pools.external.release("Hong Kong")
                return quote

        quote = read_hang_seng_tech(fallback)
        update = Observation(charts=[quote])
        update.failed = quote.chart_state == "failed"
        return update

    def _rankings(self) -> Observation | None:
        trade_date, _ = self.session.history.session_dates()
        now = datetime.now(SHANGHAI)
        if market_schedule("rankings", now)[0] and trade_date != now.date():
            return None
        if trade_date is not None and self.session.history.last_minute is None:
            return None
        with self.pools.mac.borrow("rankings") as mac:
            return ranking(mac, now)

    def _anomalies(self) -> Observation | None:
        trade_date, _ = self.session.history.session_dates()
        if trade_date is None:
            if self.session.history.empty_status is None:
                return None
            return Observation(
                anomalies=Anomalies(feed=Feed(state=self.session.history.empty_status))
            )
        now = datetime.now(SHANGHAI)
        if now.date() != trade_date and trading_phase(now, None) != "closed":
            return None
        feed = market_feed(now, now)
        closed = feed.state == "closed"
        with self.pools.mac.borrow("anomalies") as mac:
            events, alerts = self.session.events.read(
                mac, trade_date, now, closed=closed
            )
        # MAC event rows carry a time but no date and may still end at yesterday's close.
        if events.feed.as_of and events.feed.as_of > datetime.now(SHANGHAI) + MINUTE:
            source_log.warning(
                "eltdx future anomaly timestamp %s for %s",
                events.feed.as_of,
                trade_date,
            )
            return None
        with self.pools.tdx.borrow("anomalies") as client:
            quotes = stock_quotes(client, anomaly_stock_names(events), feed)
        return Observation(anomalies=events, stocks=quotes, alerts=alerts)

    def _funding(self) -> Observation | None:
        trade_date, _ = self.session.history.session_dates()
        if trade_date is None:
            if self.session.history.empty_status is None:
                return None
            return Observation(
                funding=Funding(feed=Feed(state=self.session.history.empty_status))
            )
        now = datetime.now(SHANGHAI)
        funding = read_market_flow(trade_date, now)
        if trade_date != self.session.history.dates[0]:
            return None
        if funding is not None and funding.points:
            self.session.last_funding = funding
            return Observation(funding=funding)
        cached = self.session.last_funding
        if cached.feed.as_of is not None and cached.feed.as_of.date() == trade_date:
            stale_feed = market_feed(now, cached.feed.as_of)
            if stale_feed.state == "live":
                stale_feed.state = "partial"
            return Observation(funding=cached.model_copy(update={"feed": stale_feed}))
        return Observation(funding=funding or Funding(feed=Feed(state="unavailable")))

    def _apac(self, symbol: str) -> Observation:
        fresh = read_apac_quote(symbol)
        failed = fresh.chart_state == "failed"
        empty = not fresh.points or fresh.price is None
        previous = self.session.apac_quotes.get(symbol)
        if previous and previous.points and (failed or empty):
            status = "closed" if previous.feed.state == "closed" else "delayed"
            fresh = previous.model_copy(
                update={"feed": previous.feed.model_copy(update={"state": status})}
            )
        self.session.apac_quotes[symbol] = fresh
        update = Observation(charts=[fresh])
        update.failed = failed
        return update
