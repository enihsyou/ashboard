from __future__ import annotations

import asyncio
import logging
from collections import defaultdict
from collections.abc import AsyncGenerator, Callable
from contextlib import aclosing, closing
from datetime import date, datetime, time
from functools import partial
from math import isfinite
from pathlib import Path
from threading import Event
from time import monotonic

from eltdx import ExTdxClient, MacClient, TdxClient
from eltdx.ex.models import ExInstrumentBar
from eltdx.mac.bitmap import FieldBit
from eltdx.mac.enums import Category, SortOrder, SortType
from eltdx.models.auction import AuctionSeries

from ashboard.cache import PreviousTurnoverCache
from ashboard.models import (
    Anomalies,
    Availability,
    BreadthCounts,
    BreadthDistribution,
    Feed,
    Funding,
    IndexFunding,
    MarketUpdate,
    PricePoint,
    Quote,
    Turnover,
    TurnoverPoint,
)
from ashboard.schedule import (
    MAINLAND,
    SHANGHAI,
    auction_snapshot_due,
    continuous_open,
    market_schedule,
    trading_phase,
)
from ashboard.sources.anomaly_charts import AnomalyCharts
from ashboard.sources.anomaly_quotes import (
    EXCHANGES,
    stock_quotes,
    with_anomaly_quotes,
)
from ashboard.sources.clients import one_off_client, request, tdx_client
from ashboard.sources.eastmoney import read_market_flow
from ashboard.sources.live_quotes import live_quotes, quote_from_refresh
from ashboard.sources.minute_bars import MinuteBars, read_market_bars
from ashboard.sources.overseas import APAC_SYMBOLS, read_apac_quote, read_hang_seng_tech
from ashboard.sources.quotes import (
    DOMESTIC_INDEXES,
    domestic_charts,
    domestic_quotes,
    free_float_shares,
    hang_seng_tech,
    index_code,
    ranking,
)
from ashboard.sources.totals import (
    BREADTH_INDEXES,
    MAINLAND_MARKETS,
    MARKET_INDEXES,
    MARKET_PREFIXES,
    breadth_points,
    latest_session,
    market_feed,
    percent_distribution,
    turnover_points,
)
from ashboard.sources.unusual import EventWindow, latest_event_time, read_stock_history

log = logging.getLogger("uvicorn.error")

DISTRIBUTION_LIMIT = 6_400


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
        self._session: tuple[date | None, date | None] = (None, None)
        self._last_minute: datetime | None = None
        self._logged_open: dict[str, datetime] = {}
        self._market_history_loaded = Event()
        self._empty_status: Availability | None = None
        self._previous_turnover = PreviousTurnoverCache(cache_dir)
        self._last_funding = Funding()
        self._hk_bars: dict[datetime, ExInstrumentBar] = {}
        self._apac_quotes: dict[str, Quote] = {}
        self.events = EventWindow()
        self._share_session: date | None = None
        self._share_expiry = 0.0
        self._shares: dict[str, float] = {}
        self._minute_bars = MinuteBars()
        self._anomaly_charts = AnomalyCharts()

    def _hold_undated(self, now: datetime) -> bool:
        # Neither the auction's old close nor a new quote belongs on the other day's snapshot.
        if (
            now.weekday() >= 5
            or not MAINLAND.auction.start <= now.time() < MAINLAND.afternoon.end
        ):
            return False
        return now.time() < MAINLAND.morning.start or self._session[0] not in (
            None,
            now.date(),
        )

    def collectors(self) -> dict[str, tuple[float, Callable[[], MarketUpdate | None]]]:
        def continuous(read: Callable[[], MarketUpdate | None]) -> MarketUpdate | None:
            return None if self._hold_undated(datetime.now(SHANGHAI)) else read()

        def index_quotes() -> MarketUpdate | None:
            now = datetime.now(SHANGHAI)
            if not auction_snapshot_due(now):
                return continuous(self._index_quotes)
            update = self._index_quotes()
            if self._session_dates()[0] != now.date():
                update = None
            if update is None:
                update = MarketUpdate()
                update._read_failed = True
            else:
                update.trade_date = now.date().isoformat()
            return update

        def session_breadth(
            name: str, read: Callable[[], MarketUpdate | None]
        ) -> MarketUpdate | None:
            now = datetime.now(SHANGHAI)
            update = read()
            if update is None:
                return None
            session, _ = self._session_dates()
            if market_schedule(name, now)[0] and session != now.date():
                return None
            if session is not None:
                update.trade_date = session.isoformat()
            return update

        return {
            "index quotes": (1, index_quotes),
            "breadth counts": (
                1,
                partial(session_breadth, "breadth counts", self._breadth_counts),
            ),
            "market history": (5, self._market_history),
            "index charts": (5, self._index_charts),
            "index funding": (5, partial(continuous, self._index_funding)),
            "Hong Kong": (5, self._hong_kong),
            "distribution": (
                15,
                partial(session_breadth, "distribution", self._distribution),
            ),
            "rankings": (5, partial(continuous, self._rankings)),
            "anomalies": (2.5, self._anomalies),
            "funding": (30, self._funding),
            **{symbol: (60, partial(self._apac, symbol)) for symbol in APAC_SYMBOLS},
        }

    def preconnect(self, name: str) -> None:
        started = monotonic()
        self._mainland[name].connect()
        if name == "index charts":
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
        quotes = domestic_quotes(
            self._mainland["index quotes"], matched_only=auction_snapshot_due(now)
        )
        if not quotes:
            return None
        # The snapshot exposes a raw time without a documented encoding or date.
        feed = market_feed(now)
        for quote in quotes:
            quote.feed = feed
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
                if now < opening or self._hold_undated(now):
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

    def _breadth_counts(self) -> MarketUpdate | None:
        client = self._mainland["breadth counts"]
        # TDX encodes advances, declines and unchanged counts in last/open/low.
        rows = request(
            "market statistics", lambda: client.quotes.legacy(list(BREADTH_INDEXES))
        )
        if not rows or len(rows) != len(BREADTH_INDEXES):
            return None
        if {row.code for row in rows if row.high_price} != {
            symbol[2:] for symbol in BREADTH_INDEXES
        }:
            return None
        up = round(sum(row.last_price for row in rows))
        down = round(sum(row.open_price for row in rows))
        flat = round(sum(row.low_price for row in rows))
        if min(up, down, flat) < 0 or not (up or down or flat):
            return None
        return MarketUpdate(
            breadth_counts=BreadthCounts(
                feed=market_feed(datetime.now(SHANGHAI)), up=up, down=down, flat=flat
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
            return self._read_market_history()
        finally:
            self._market_history_loaded.set()

    def _read_market_history(self) -> MarketUpdate:
        client = self._mainland["market history"]
        now = datetime.now(SHANGHAI)
        day = now.date()
        session, prior = self._session
        if (
            session == day
            and MAINLAND.auction.start <= now.time() < MAINLAND.morning.start
        ):
            return MarketUpdate(trade_date=day.isoformat(), phase="preopen")
        bars = request(
            "market minute bars",
            lambda: self._minute_bars.read(client, count=241),
        )
        if bars and now.time() < MAINLAND.morning.start:
            # The server can send today’s 09:31 placeholder before the auction.
            bars = [bar for bar in bars if bar.time.astimezone(SHANGHAI).date() < day]
        latest = bars[-1].time.astimezone(SHANGHAI).date() if bars else None
        if (
            day not in (latest, session)
            and now.weekday() < 5
            and MAINLAND.auction.start <= now.time() < time(9, 31)
        ):
            # Without an explicit date TDX can return the last trading day's auction.
            auction: AuctionSeries | None = request(
                "opening auction",
                lambda: client.auctions.series(MARKET_INDEXES[0], day),
            )
            if auction and any(
                isfinite(p.price) and p.price > 0 for p in auction.points
            ):
                self._session = (day, latest or session)
                self._last_minute = None
                session = day
        if session is not None and (latest is None or latest < session):
            return MarketUpdate(
                trade_date=session.isoformat(),
                phase=trading_phase(now, self._last_minute),
            )
        if not bars:
            update = MarketUpdate(
                phase=trading_phase(now, self._last_minute),
                breadth_points_state="failed" if bars is None else "ready",
            )
            self._empty_status = "unavailable" if bars is None else "closed"
            update.turnover = Turnover(feed=Feed(status=self._empty_status))
            return update
        today, previous = latest_session(bars)
        last_minute = today[-1].time.astimezone(SHANGHAI)
        previous_date = previous[-1].time.date() if previous else None
        self._last_minute = last_minute
        self._log_first_minute("涨跌家数和成交额", last_minute)
        self._session = (
            last_minute.date(),
            previous_date or (prior if latest == session else session),
        )
        return MarketUpdate(
            trade_date=last_minute.date().isoformat(),
            phase=trading_phase(now, last_minute),
            breadth_points=breadth_points(today),
            breadth_points_state="ready",
            turnover=Turnover(
                feed=market_feed(now, last_minute), points=turnover_points(today, [])
            ),
        )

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

    def read_previous_turnover(self, trade_date: date) -> list[TurnoverPoint] | None:
        cached = self._previous_turnover.load(trade_date)
        if cached is not None:
            return cached
        with one_off_client() as client:
            prior = request(
                "previous turnover",
                lambda: read_market_bars(client, 500, before=trade_date),
            )
        if not prior:
            return None
        points = turnover_points([], prior)
        self._previous_turnover.store(trade_date, points)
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

    def _distribution(self) -> MarketUpdate:
        mac = self._mac["distribution"]
        now = datetime.now(SHANGHAI)
        quotes = request(
            "A-share distribution",
            lambda: mac.get_stock_quotes_list(
                Category.A,
                count=DISTRIBUTION_LIMIT,
                sort_type=SortType.CODE,
                sort_order=SortOrder.ASC,
                fields=[
                    FieldBit.PRE_CLOSE,
                    FieldBit.CLOSE,
                    FieldBit.VOL,
                    FieldBit.OPEN_AMOUNT,
                ],
            ),
        )
        feed = market_feed(now)
        if quotes is None:
            update = MarketUpdate(
                breadth_distribution=BreadthDistribution(
                    feed=Feed(status="unavailable")
                )
            )
            update._read_failed = True
            return update
        markets = {row.market for row in quotes}
        if (
            not markets.issuperset(MAINLAND_MARKETS)
            or len(quotes) >= DISTRIBUTION_LIMIT
        ):
            feed.status = "partial"
        distribution = percent_distribution(quotes, feed)
        update = MarketUpdate(breadth_distribution=distribution)
        update._read_failed = distribution.stats is None or feed.status == "partial"
        return update

    def _session_dates(self) -> tuple[date | None, date | None]:
        self._market_history_loaded.wait()
        return self._session

    def _rankings(self) -> MarketUpdate | None:
        trade_date, prior_date = self._session_dates()
        if trade_date is not None and self._last_minute is None:
            return None
        client = self._mainland["rankings"]
        shares = self._read_free_float(client, trade_date, prior_date)
        return MarketUpdate(
            rankings=ranking(
                self._mac["rankings"], client, shares, datetime.now(SHANGHAI)
            )
        )

    def _anomalies(self) -> MarketUpdate | None:
        trade_date, _ = self._session_dates()
        if trade_date is None:
            if self._empty_status is None:
                return None
            return MarketUpdate(
                anomalies=Anomalies(feed=Feed(status=self._empty_status))
            )
        now = datetime.now(SHANGHAI)
        if (
            now.date() != trade_date
            and now.weekday() < 5
            and MAINLAND.auction.start <= now.time() < MAINLAND.afternoon.end
        ):
            return None
        feed = market_feed(now)
        closed = feed.status == "closed"
        mac = self._mac["anomalies"]
        events = self.events.read(mac, trade_date, now, closed=closed)
        # MAC event rows carry a time but no date and may still end at yesterday's close.
        if events.feed.as_of and events.feed.as_of > now:
            return None
        shares = self._shares if self._share_session == trade_date else None
        anomalies = with_anomaly_quotes(
            self._mainland["anomalies"], events, feed, shares
        )
        return MarketUpdate(anomalies=anomalies)

    def read_alert_quotes(self, symbols: list[str]) -> list[Quote]:
        with tdx_client() as client:
            now = datetime.now(SHANGHAI)
            quotes = stock_quotes(
                client, {symbol: symbol for symbol in symbols}, market_feed(now, now)
            )
            return list(quotes.values())

    async def stream_alert_quotes(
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
    ) -> Anomalies | None:
        with closing(MacClient(timeout=3)) as mac:
            page = request(
                "anomaly history",
                lambda: read_stock_history(mac, trade_date, offsets),
            )
        if page is None or not page.items:
            return page
        now = datetime.now(SHANGHAI)
        page.feed = market_feed(now, latest_event_time(page, trade_date, SHANGHAI))
        feed = market_feed(now)
        with one_off_client() as client:
            shares = self._shares if self._share_session == trade_date else None
            return with_anomaly_quotes(client, page, feed, shares)

    async def read_anomaly_chart(
        self, trade_date: date, symbol: str
    ) -> list[PricePoint] | None:
        return await self._anomaly_charts.read(trade_date, symbol)

    def _funding(self) -> MarketUpdate | None:
        trade_date, _ = self._session_dates()
        if trade_date is None:
            if self._empty_status is None:
                return None
            return MarketUpdate(funding=Funding(feed=Feed(status=self._empty_status)))
        now = datetime.now(SHANGHAI)
        funding = read_market_flow(trade_date, now)
        if trade_date != self._session[0]:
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

    def _read_free_float(
        self, client: TdxClient, session: date | None, previous: date | None
    ) -> dict[str, float]:
        if session is None:
            return {}
        now = monotonic()
        if session != self._share_session or now >= self._share_expiry:
            self._shares = (
                request(
                    "free-float shares",
                    lambda: free_float_shares(client, session, previous),
                )
                or {}
            )
            self._share_expiry = now + (3_600 if self._shares else 300)
            self._share_session = session
        return self._shares
