from __future__ import annotations

import asyncio
import logging
from collections import defaultdict
from collections.abc import AsyncGenerator, Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import aclosing, closing
from datetime import date, datetime, timedelta
from functools import partial
from math import isfinite
from pathlib import Path
from time import monotonic

from eltdx import ExTdxClient, MacClient, TdxClient
from eltdx.api.quotes import QuoteApi
from eltdx.ex.models import ExInstrumentBar
from eltdx.mac.bitmap import FieldBit
from eltdx.models.quote import CategoryQuoteRecord

from ashboard.cache import TurnoverCache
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
    PricePoint,
    Quote,
    TurnoverPoint,
)
from ashboard.schedule import (
    MAINLAND,
    SHANGHAI,
    continuous_open,
    market_schedule,
)
from ashboard.service import Collector
from ashboard.sources.anomaly_charts import AnomalyCharts
from ashboard.sources.anomaly_quotes import (
    EXCHANGES,
    anomaly_stock_names,
    stock_quotes,
)
from ashboard.sources.clients import one_off_client, request, tdx_client
from ashboard.sources.eastmoney import read_market_flow
from ashboard.sources.live_quotes import live_quotes, quote_from_refresh
from ashboard.sources.market_history import MarketHistory
from ashboard.sources.minute_bars import MinuteBars, read_market_bars
from ashboard.sources.overseas import APAC_SYMBOLS, read_apac_quote, read_hang_seng_tech
from ashboard.sources.quotes import (
    DOMESTIC_INDEXES,
    domestic_charts,
    domestic_quotes,
    hang_seng_tech,
    index_code,
)
from ashboard.sources.rankings import ranking
from ashboard.sources.totals import (
    BREADTH_INDEXES,
    LIMIT_INDEXES,
    MAINLAND_MARKETS,
    MARKET_PREFIXES,
    limit_points,
    market_feed,
    percent_distribution,
    turnover_points,
)
from ashboard.sources.unusual import EventWindow, latest_event_time, read_stock_history

log = logging.getLogger("uvicorn.error")

DISTRIBUTION_LIMIT = 6_400
DISTRIBUTION_PAGE = 80
DISTRIBUTION_WORKERS = 4


def _finite(value: float | None) -> float | None:
    return value if value is not None and isfinite(value) else None


class EltdxSource:
    def __init__(self, *, cache_dir: Path | None = None) -> None:
        self._mainland: defaultdict[str, TdxClient] = defaultdict(tdx_client)
        self._mac: defaultdict[str, MacClient] = defaultdict(
            lambda: MacClient(timeout=3)
        )
        self._external: defaultdict[str, ExTdxClient] = defaultdict(
            lambda: ExTdxClient(timeout=3)
        )
        self._history = MarketHistory()
        self._logged_open: dict[str, datetime] = {}
        self.turnovers = TurnoverCache(cache_dir)
        self._last_funding = Funding()
        self._hk_bars: dict[datetime, ExInstrumentBar] = {}
        self._apac_quotes: dict[str, Quote] = {}
        self.events = EventWindow()
        self._minute_bars = MinuteBars()
        self._anomaly_charts = AnomalyCharts()

    def collectors(self) -> dict[str, Collector]:
        def session_update(
            name: str, read: Callable[[], MarketUpdate | None]
        ) -> MarketUpdate | None:
            now = datetime.now(SHANGHAI)
            update = read()
            if update is None:
                return None
            session, _ = self._history.session_dates()
            if session == now.date() and now.time() < MAINLAND.auction.start:
                return None
            if market_schedule(name, now)[0] and session != now.date():
                return None
            if session is not None:
                update.trade_date = session.isoformat()
            return update

        return {
            "index quotes": Collector(
                5,
                partial(session_update, "index quotes", self._index_quotes),
                stream=self.stream_index_quotes,
            ),
            "breadth counts": Collector(
                5,
                partial(session_update, "breadth counts", self._breadth_counts),
            ),
            "market history": Collector(5, self._market_history),
            "index charts": Collector(5, self._index_charts),
            "index funding": Collector(
                5,
                partial(session_update, "index funding", self._index_funding),
            ),
            "Hong Kong": Collector(30, self._hong_kong),
            "rankings": Collector(5, self._rankings),
            "anomalies": Collector(2.5, self._anomalies),
            "funding": Collector(20, self._funding),
            **{
                symbol: Collector(30, partial(self._apac, symbol))
                for symbol in APAC_SYMBOLS
            },
        }

    def preconnect(self, name: str) -> None:
        started = monotonic()
        if name != "index funding":
            self._mainland[name].connect()
        if name in {"index funding", "index charts"}:
            self._mac[name].connect()
        log.info(
            "%s 预连接完成，时间 %s，耗时 %.3f 秒",
            name,
            datetime.now(SHANGHAI).isoformat(),
            monotonic() - started,
        )

    def release_client(self, name: str) -> None:
        for clients in (self._mainland, self._mac, self._external):
            client = clients.pop(name, None)
            if client is not None:
                request("close", client.close)

    def close(self) -> None:
        for name in self._mainland.keys() | self._mac.keys() | self._external.keys():
            self.release_client(name)

    def _index_quotes(self) -> MarketUpdate | None:
        now = datetime.now(SHANGHAI)
        # The snapshot exposes a raw time without a documented encoding or date.
        quotes = domestic_quotes(
            self._mainland["index quotes"],
            market_feed(now),
        )
        if not quotes:
            return None
        update = MarketUpdate(index_quotes=quotes)
        update._read_failed = len(quotes) < len(DOMESTIC_INDEXES) or any(
            quote.price is None for quote in quotes
        )
        return update

    async def stream_index_quotes(
        self, stop: asyncio.Event, deadline: float
    ) -> AsyncGenerator[MarketUpdate | None, None]:
        indexes = {symbol: (name, market) for symbol, name, market in DOMESTIC_INDEXES}
        started = monotonic()
        now = datetime.now(SHANGHAI)
        opening = continuous_open(now)
        baseline: dict[str, float] = {}
        activated = changed = False
        log.info("指数订阅开始，时间 %s", now.isoformat())
        async with aclosing(live_quotes(list(indexes), deadline, stop=stop)) as updates:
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
                    quote_from_refresh(row, *indexes[row.full_code], feed)
                    for row in records
                ]
                yield MarketUpdate(index_quotes=quotes) if quotes else None

    def _index_funding(self) -> MarketUpdate:
        client = self._mac["index funding"]
        fields = [FieldBit.MAIN_NET_AMOUNT, FieldBit.MAIN_BUY_NET_AMOUNT]
        codes = [index_code(symbol) for symbol, _, _ in DOMESTIC_INDEXES]
        quotes = request(
            "index funding",
            lambda: client.get_stock_quotes(codes, fields=fields),
        )
        if not quotes:
            return MarketUpdate(index_funding=None)
        return MarketUpdate(
            index_funding={
                MARKET_PREFIXES[row.market] + row.code: IndexFunding(
                    main_net=_finite(
                        row.fields.get(FieldBit.MAIN_NET_AMOUNT.field_name)
                    ),
                    main_buy_net=_finite(
                        row.fields.get(FieldBit.MAIN_BUY_NET_AMOUNT.field_name)
                    ),
                )
                for row in quotes
            }
        )

    def read_limits(self) -> list[BreadthPoint]:
        with one_off_client() as client:
            series = request(
                "limit counts", lambda: client.minutes.today(list(LIMIT_INDEXES))
            )
        return limit_points(series) if series else []

    def _breadth_counts(self) -> MarketUpdate | None:
        client = self._mainland["breadth counts"]
        # TDX encodes advances, declines and unchanged counts in last/open/low.
        rows = request(
            "market statistics", lambda: client.quotes.legacy([*BREADTH_INDEXES, *LIMIT_INDEXES])
        )
        quotes = {"sh" + row.code: row for row in rows or []}
        if not all(key in quotes and quotes[key].high_price for key in BREADTH_INDEXES):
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
            return None
        return MarketUpdate(
            breadth_counts=BreadthCounts(
                feed=market_feed(datetime.now(SHANGHAI)), up=up, down=down, flat=flat,
                limit_up=limit_up, limit_down=limit_down,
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
            update = self._history.read(
                self._mainland["market history"],
                self._minute_bars,
                datetime.now(SHANGHAI),
            )
            self._log_first_minute("涨跌家数和成交额", self._history.last_minute)
            return update
        finally:
            self._history.loaded.set()

    def read_stock_list(self) -> list[dict[str, str]] | None:
        with one_off_client() as client:
            rows = request("stock list", client.helpers.latest_stock_list)
        if rows is None:
            return None
        return [
            {"symbol": row.full_code, "name": row.name}
            for row in rows
            if row.market_id in MAINLAND_MARKETS
        ]

    def read_turnover(self, trade_date: date) -> list[TurnoverPoint] | None:
        cached = self.turnovers.load(trade_date)
        if cached is not None:
            return cached
        with one_off_client() as client:
            prior = request(
                "daily turnover",
                lambda: read_market_bars(client, 500, target=trade_date),
            )
        if not prior:
            return None
        points = turnover_points(prior)
        self.turnovers.store(trade_date, points)
        return points

    def _index_charts(self) -> MarketUpdate | None:
        now = datetime.now(SHANGHAI)
        charts = domestic_charts(
            self._mainland["index charts"],
            self._mac["index charts"],
            now,
            self._minute_bars,
        )
        for chart in charts:
            if chart.chart_feed:
                self._log_first_minute(chart.name, chart.chart_feed.as_of)
        return MarketUpdate(index_charts=charts) if charts else None

    def _hong_kong(self) -> MarketUpdate:
        if quote := read_hang_seng_tech():
            return MarketUpdate(hong_kong=quote)
        quote = hang_seng_tech(self._external["Hong Kong"], self._hk_bars)
        update = MarketUpdate(hong_kong=quote)
        if quote.chart_state == "failed":
            update._read_failed = True
            client = self._external.pop("Hong Kong")
            request("close", client.close)
        return update

    def read_distribution(self) -> BreadthDistribution:
        quotes: list[CategoryQuoteRecord] = []
        with (
            one_off_client(pool_size=DISTRIBUTION_WORKERS) as client,
            ThreadPoolExecutor(DISTRIBUTION_WORKERS) as pool,
        ):
            # Last and previous close share a scale, so skip loading price decimals.
            assert client.transport is not None
            api = QuoteApi(client.transport)

            def page(start: int) -> tuple[CategoryQuoteRecord, ...]:
                return api.list_by_category(
                    "沪深A股", sort_by="代码", ascending=True,
                    start=start, count=DISTRIBUTION_PAGE,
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
        return ranking(self._mac["rankings"], now)

    def _anomalies(self) -> MarketUpdate | None:
        trade_date, _ = self._history.session_dates()
        if trade_date is None:
            if self._history.empty_status is None:
                return None
            return MarketUpdate(
                anomalies=Anomalies(feed=Feed(status=self._history.empty_status))
            )
        now = datetime.now(SHANGHAI)
        if (
            now.date() != trade_date
            and now.weekday() < 5
            and MAINLAND.auction.start <= now.time() < MAINLAND.afternoon.end
        ):
            return None
        feed = market_feed(now, now)
        closed = feed.status == "closed"
        mac = self._mac["anomalies"]
        events = self.events.read(mac, trade_date, now, closed=closed)
        # MAC event rows carry a time but no date and may still end at yesterday's close.
        if events.feed.as_of and events.feed.as_of > datetime.now(SHANGHAI) + timedelta(
            minutes=1
        ):
            return None
        quotes = stock_quotes(
            self._mainland["anomalies"], anomaly_stock_names(events), feed
        )
        return MarketUpdate(anomalies=events, stock_quotes=quotes)

    def read_stock_quotes(self, symbols: list[str]) -> list[Quote]:
        with tdx_client() as client:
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
                        row, row.full_code, EXCHANGES[row.full_code[:2]], feed
                    )
                    for row in records
                ]

    def read_anomaly_history(
        self, trade_date: date, offsets: tuple[int, ...]
    ) -> AnomalyPage | None:
        with closing(MacClient(timeout=3)) as mac:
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
        with one_off_client() as client:
            quotes = stock_quotes(client, anomaly_stock_names(page), feed)
        return AnomalyPage(**dict(page), stock_quotes=quotes)

    async def read_anomaly_chart(
        self, trade_date: date, symbol: str
    ) -> list[PricePoint] | None:
        return await self._anomaly_charts.read(trade_date, symbol)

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
        update = MarketUpdate(
            apac=[
                self._apac_quotes[key]
                for key in APAC_SYMBOLS
                if key in self._apac_quotes
            ]
        )
        update._read_failed = failed
        return update
