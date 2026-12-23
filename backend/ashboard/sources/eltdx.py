from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncGenerator, Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import aclosing
from datetime import date, datetime
from functools import partial
from pathlib import Path
from time import monotonic

from eltdx.api.quotes import QuoteApi
from eltdx.ex.models import ExInstrumentBar
from eltdx.mac.bitmap import FieldBit
from eltdx.models.quote import CategoryQuoteRecord

from ashboard.cache import TurnoverCache
from ashboard.calendar import (
    AUCTION,
    SHANGHAI,
    continuous_open,
    market_schedule,
    trading_phase,
)
from ashboard.constants import (
    ANOMALY_INTERVAL,
    DISTRIBUTION_LIMIT,
    DISTRIBUTION_PAGE,
    DISTRIBUTION_WORKERS,
    FUNDING_INTERVAL,
    MAINLAND_INTERVAL,
    MINUTE,
    OVERSEAS_INTERVAL,
    TURNOVER_BARS,
)
from ashboard.instruments import (
    APAC_SYMBOLS,
    DOMESTIC_INDEXES,
    INDEXES,
    MAINLAND_MARKETS,
    MARKET_PREFIXES,
    security,
)
from ashboard.models import (
    Anomalies,
    AnomalyPage,
    BreadthCounts,
    BreadthDistribution,
    BreadthPoint,
    Feed,
    Funding,
    IndexFunding,
    MarketUpdate,
    Quote,
    TurnoverPoint,
)
from ashboard.service import Collector
from ashboard.sources.anomaly_quotes import (
    anomaly_stock_names,
    stock_quotes,
)
from ashboard.sources.clients import MarketPools, finite_metric, request
from ashboard.sources.eastmoney import read_market_flow
from ashboard.sources.live_quotes import live_quotes, quote_from_refresh
from ashboard.sources.market_history import MarketHistory
from ashboard.sources.minute_bars import MinuteBars, read_market_bars
from ashboard.sources.overseas import read_apac_quote, read_hang_seng_tech
from ashboard.sources.quotes import (
    domestic_charts,
    domestic_quotes,
    hang_seng_tech,
    index_code,
)
from ashboard.sources.rankings import ranking
from ashboard.sources.stock_series import StockSeriesPool
from ashboard.sources.totals import (
    BREADTH_INDEXES,
    LIMIT_INDEXES,
    limit_points,
    market_feed,
    percent_distribution,
    turnover_points,
)
from ashboard.sources.unusual import EventWindow, latest_event_time, read_stock_history

log = logging.getLogger("uvicorn.error")
source_log = logging.getLogger(__name__)


class EltdxSource:
    def __init__(
        self, *, cache_dir: Path | None = None, pools: MarketPools | None = None
    ) -> None:
        self.pools = pools or MarketPools()
        self._history = MarketHistory()
        self._logged_open: dict[str, datetime] = {}
        self.turnovers = TurnoverCache(cache_dir)
        self._last_funding = Funding()
        self._hk_bars: dict[datetime, ExInstrumentBar] = {}
        self._apac_quotes: dict[str, Quote] = {}
        self.events = EventWindow()
        self._minute_bars = MinuteBars()
        self.stocks = StockSeriesPool(self.pools)

    def collectors(self) -> dict[str, Collector]:
        def session_update(
            name: str, read: Callable[[], MarketUpdate | None]
        ) -> MarketUpdate | None:
            now = datetime.now(SHANGHAI)
            update = read()
            if update is None:
                return None
            session, _ = self._history.session_dates()
            if session == now.date() and now.time() < AUCTION.start:
                return None
            if market_schedule(name, now)[0] and session != now.date():
                return None
            if session is not None:
                update.trade_date = session
            return update

        return {
            "index quotes": Collector(
                MAINLAND_INTERVAL,
                partial(session_update, "index quotes", self._index_quotes),
                stream=self.stream_index_quotes,
            ),
            "breadth counts": Collector(
                MAINLAND_INTERVAL,
                partial(session_update, "breadth counts", self._breadth_counts),
            ),
            "market history": Collector(MAINLAND_INTERVAL, self._market_history),
            "index charts": Collector(MAINLAND_INTERVAL, self._index_charts),
            "index funding": Collector(
                MAINLAND_INTERVAL,
                partial(session_update, "index funding", self._index_funding),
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

    def _index_quotes(self) -> MarketUpdate | None:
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
        update = MarketUpdate(index_quotes=quotes)
        update._read_failed = len(quotes) < len(DOMESTIC_INDEXES) or any(
            quote.price is None for quote in quotes
        )
        return update

    async def stream_index_quotes(
        self, stop: asyncio.Event, deadline: float
    ) -> AsyncGenerator[MarketUpdate | None, None]:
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
                if now < opening or self._history.dates[0] not in (None, now.date()):
                    yield None
                    continue
                feed = market_feed(now)
                quotes = [
                    quote_from_refresh(row, INDEXES[row.full_code], feed)
                    for row in records
                ]
                yield MarketUpdate(index_quotes=quotes) if quotes else None

    def _index_funding(self) -> MarketUpdate:
        fields = [FieldBit.MAIN_NET_AMOUNT, FieldBit.MAIN_BUY_NET_AMOUNT]
        codes = [index_code(symbol) for symbol in DOMESTIC_INDEXES]
        with self.pools.mac.borrow("index funding") as client:
            quotes = request(
                "index funding",
                lambda: client.get_stock_quotes(codes, fields=fields),
            )
        if not quotes:
            return MarketUpdate(index_funding=None)
        return MarketUpdate(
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

    def read_limits(self) -> list[BreadthPoint]:
        with self.pools.tdx.borrow() as client:
            series = request(
                "limit counts", lambda: client.minutes.today(list(LIMIT_INDEXES))
            )
        return limit_points(series) if series else []

    def _breadth_counts(self) -> MarketUpdate | None:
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
        return MarketUpdate(
            breadth_counts=BreadthCounts(
                feed=market_feed(datetime.now(SHANGHAI)),
                up=up,
                down=down,
                flat=flat,
                limit_up=limit_up,
                limit_down=limit_down,
            )
        )

    def _log_first_minute(self, name: str, stamp: datetime | None) -> None:
        now = datetime.now(SHANGHAI)
        opening = continuous_open(now)
        if (
            stamp
            and stamp > opening
            and now >= opening
            and self._logged_open.get(name) != opening
        ):
            self._logged_open[name] = opening
            log.info(
                "%s 首个分时点 %s，时间 %s，距开盘 %.3f 秒",
                name,
                stamp.strftime("%H:%M"),
                now.isoformat(),
                (now - opening).total_seconds(),
            )

    def _market_history(self) -> MarketUpdate:
        try:
            with self.pools.tdx.borrow("market history") as client:
                update = self._history.read(
                    client, self._minute_bars, datetime.now(SHANGHAI)
                )
            self._log_first_minute("涨跌家数和成交额", self._history.last_minute)
            return update
        finally:
            self._history.loaded.set()

    def read_stock_list(self) -> list[dict[str, str]] | None:
        with self.pools.tdx.borrow() as client:
            rows = request("stock list", client.helpers.latest_stock_list)
        if rows is None:
            return None
        result = []
        for row in rows:
            if row.market_id not in MAINLAND_MARKETS:
                continue
            if not row.name:
                source_log.warning(
                    "eltdx stock catalog: missing name for %s", row.full_code
                )
                continue
            result.append({"symbol": row.full_code, "name": row.name})
        if not result:
            source_log.warning("eltdx stock catalog returned no named securities")
        return result

    def read_turnover(self, trade_date: date) -> list[TurnoverPoint] | None:
        cached = self.turnovers.load(trade_date)
        if cached is not None:
            return cached
        with self.pools.tdx.borrow() as client:
            prior = request(
                "daily turnover",
                lambda: read_market_bars(client, TURNOVER_BARS, target=trade_date),
            )
        if not prior:
            return None
        points = turnover_points(prior)
        self.turnovers.store(trade_date, points)
        return points

    def _index_charts(self) -> MarketUpdate | None:
        now = datetime.now(SHANGHAI)
        with (
            self.pools.tdx.borrow("index charts") as client,
            self.pools.mac.borrow("index charts") as mac,
        ):
            charts = domestic_charts(client, mac, now, self._minute_bars)
        for chart in charts:
            if chart.chart_feed:
                self._log_first_minute(chart.name, chart.chart_feed.as_of)
        return MarketUpdate(index_charts=charts) if charts else None

    def _hong_kong(self) -> MarketUpdate:
        def fallback() -> Quote:
            with self.pools.external.borrow("Hong Kong") as client:
                quote = hang_seng_tech(client, self._hk_bars)
                if quote.chart_state == "failed":
                    self.pools.external.release("Hong Kong")
                return quote

        quote = read_hang_seng_tech(fallback)
        update = MarketUpdate(hong_kong=quote)
        update._read_failed = quote.chart_state == "failed"
        return update

    def read_distribution(self) -> BreadthDistribution:
        quotes: list[CategoryQuoteRecord] = []
        with (
            self.pools.tdx.borrow() as client,
            ThreadPoolExecutor(DISTRIBUTION_WORKERS) as pool,
        ):
            # Last and previous close share a scale, so skip loading price decimals.
            assert client.transport is not None
            api = QuoteApi(client.transport)

            def page(start: int) -> tuple[CategoryQuoteRecord, ...]:
                return api.list_by_category(
                    "沪深A股",
                    sort_by="代码",
                    ascending=True,
                    start=start,
                    count=DISTRIBUTION_PAGE,
                ).records

            starts = range(0, DISTRIBUTION_LIMIT, DISTRIBUTION_PAGE)
            for rows in pool.map(page, starts):
                # Beyond the last page TDX can repeat one placeholder 80 times.
                if len(rows) > 1 and rows[0].full_code == rows[-1].full_code:
                    break
                quotes.extend(rows)
                if len(rows) < DISTRIBUTION_PAGE:
                    break
        now = datetime.now(SHANGHAI)
        feed = market_feed(now, now)
        markets = {row.market_id for row in quotes}
        if (
            not markets.issuperset(MAINLAND_MARKETS)
            or len(quotes) >= DISTRIBUTION_LIMIT
        ):
            feed.status = "partial"
        return percent_distribution(quotes, feed)

    def _rankings(self) -> MarketUpdate | None:
        trade_date, _ = self._history.session_dates()
        now = datetime.now(SHANGHAI)
        if market_schedule("rankings", now)[0] and trade_date != now.date():
            return None
        if trade_date is not None and self._history.last_minute is None:
            return None
        with self.pools.mac.borrow("rankings") as mac:
            return ranking(mac, now)

    def _anomalies(self) -> MarketUpdate | None:
        trade_date, _ = self._history.session_dates()
        if trade_date is None:
            if self._history.empty_status is None:
                return None
            return MarketUpdate(
                anomalies=Anomalies(feed=Feed(status=self._history.empty_status))
            )
        now = datetime.now(SHANGHAI)
        if now.date() != trade_date and trading_phase(now, None) != "closed":
            return None
        feed = market_feed(now, now)
        closed = feed.status == "closed"
        with self.pools.mac.borrow("anomalies") as mac:
            events = self.events.read(mac, trade_date, now, closed=closed)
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
        return MarketUpdate(anomalies=events, stock_quotes=quotes)

    def read_stock_quotes(self, symbols: list[str]) -> list[Quote]:
        with self.pools.tdx.borrow() as client:
            now = datetime.now(SHANGHAI)
            quotes = stock_quotes(
                client, {symbol: symbol for symbol in symbols}, market_feed(now, now)
            )
            return list(quotes.values())

    async def stream_stock_quotes(
        self, symbols: list[str], deadline: float
    ) -> AsyncGenerator[list[Quote], None]:
        async with aclosing(live_quotes(symbols, deadline)) as updates:
            async for records in updates:
                now = datetime.now(SHANGHAI)
                feed = market_feed(now, now)
                yield [
                    quote_from_refresh(
                        row, security(row.full_code, row.full_code), feed
                    )
                    for row in records
                ]

    def read_anomaly_history(
        self, trade_date: date, offsets: tuple[int, ...]
    ) -> AnomalyPage | None:
        with self.pools.mac.borrow() as mac:
            page = request(
                "anomaly history",
                lambda: read_stock_history(mac, trade_date, offsets),
            )
        if page is None:
            return None
        if not page.items:
            return AnomalyPage(**dict(page))
        now = datetime.now(SHANGHAI)
        page.feed = market_feed(now, latest_event_time(page, trade_date, SHANGHAI))
        feed = market_feed(now, now)
        with self.pools.tdx.borrow() as client:
            quotes = stock_quotes(client, anomaly_stock_names(page), feed)
        return AnomalyPage(**dict(page), stock_quotes=quotes)

    def _funding(self) -> MarketUpdate | None:
        trade_date, _ = self._history.session_dates()
        if trade_date is None:
            if self._history.empty_status is None:
                return None
            return MarketUpdate(
                funding=Funding(feed=Feed(status=self._history.empty_status))
            )
        now = datetime.now(SHANGHAI)
        funding = read_market_flow(trade_date, now)
        if trade_date != self._history.dates[0]:
            return None
        if funding is not None and funding.points:
            self._last_funding = funding
            return MarketUpdate(funding=funding)
        cached = self._last_funding
        if cached.feed.as_of is not None and cached.feed.as_of.date() == trade_date:
            stale_feed = market_feed(now, cached.feed.as_of)
            if stale_feed.status == "live":
                stale_feed.status = "partial"
            return MarketUpdate(funding=cached.model_copy(update={"feed": stale_feed}))
        return MarketUpdate(funding=funding or Funding(feed=Feed(status="unavailable")))

    def _apac(self, symbol: str) -> MarketUpdate:
        fresh = read_apac_quote(symbol)
        failed = fresh.chart_state == "failed"
        empty = not fresh.points or fresh.price is None
        previous = self._apac_quotes.get(symbol)
        if previous and previous.points and (failed or empty):
            status = "closed" if previous.feed.status == "closed" else "delayed"
            fresh = previous.model_copy(
                update={"feed": previous.feed.model_copy(update={"status": status})}
            )
        self._apac_quotes[symbol] = fresh
        update = MarketUpdate(apac=[fresh])
        update._read_failed = failed
        return update
