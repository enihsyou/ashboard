from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncGenerator, Callable, Iterator
from contextlib import aclosing, contextmanager
from datetime import date, datetime, time
from math import isfinite
from pathlib import Path
from threading import Event
from time import monotonic
from typing import cast
from zoneinfo import ZoneInfo

from eltdx import ExTdxClient, MacClient, TdxClient
from eltdx.ex.models import ExInstrumentBar
from eltdx.mac.bitmap import FieldBit
from eltdx.mac.enums import Category, SortOrder, SortType
from eltdx.models.kline import KlineSeries
from pydantic import TypeAdapter

from ashboard.models import (
    Anomalies,
    BreadthCounts,
    BreadthDistribution,
    Feed,
    FlowValues,
    Funding,
    LoadState,
    MarketUpdate,
    PricePoint,
    Quote,
    Turnover,
    TurnoverPoint,
)
from ashboard.sources.anomaly_quotes import (
    EXCHANGES,
    anomaly_stock_names,
    stock_quotes,
    with_anomaly_quotes,
)
from ashboard.sources.live_quotes import live_quotes, quote_from_refresh
from ashboard.sources.minute_bars import MinuteBars, minute_bar_count
from ashboard.sources.niuguwang import read_funding
from ashboard.sources.overseas import read_apac_quote
from ashboard.sources.quotes import (
    DOMESTIC_INDEXES,
    SHANGHAI_INDEX,
    domestic_charts,
    domestic_quotes,
    free_float_shares,
    hang_seng_tech,
    ranking,
    request,
)
from ashboard.sources.totals import (
    breadth_points,
    latest_session,
    market_feed,
    percent_bins,
    trading_phase,
    turnover_points,
)
from ashboard.sources.unusual import EventWindow, read_stock_history

log = logging.getLogger(__name__)
SHANGHAI = ZoneInfo("Asia/Shanghai")
MARKET_INDEX = "sh880001"


_previous_series = TypeAdapter(tuple[date, list[TurnoverPoint]])


class EltdxSource:
    def __init__(self, *, cache_dir: Path | None = None) -> None:
        self._cache_dir = cache_dir
        self._mainland: dict[str, TdxClient] = {}
        self._mac: dict[str, MacClient] = {}
        self._external: dict[str, ExTdxClient] = {}
        self._session: tuple[datetime | None, date | None] = (None, None)
        self._market_history_loaded = Event()
        self._market_history_state: LoadState = "loading"
        self._previous_turnover: tuple[date, list[TurnoverPoint]] | None = None
        self._last_funding = Funding()
        self._hk_bars: dict[datetime, ExInstrumentBar] = {}
        self._apac_quotes: dict[str, Quote] = {}
        self.events = EventWindow()
        self._share_session: date | None = None
        self._share_expiry = 0.0
        self._shares: dict[str, float] = {}
        self._minute_bars = MinuteBars()
        self._anomaly_chart_session: date | None = None
        self._anomaly_chart_cache: dict[str, tuple[float, list[PricePoint]]] = {}
        self._anomaly_chart_pending: dict[
            tuple[date, str], asyncio.Task[list[PricePoint] | None]
        ] = {}

    def collectors(self) -> dict[str, tuple[float, Callable[[], MarketUpdate | None]]]:
        return {
            "index quotes": (1, self._index_quotes),
            "breadth counts": (1, self._breadth_counts),
            "market history": (5, self._market_history),
            "index charts": (5, self._index_charts),
            "Shanghai funding": (5, self._shanghai_funding),
            "Hong Kong": (5, self._hong_kong),
            "distribution": (15, self._distribution),
            "rankings": (5, self._rankings),
            "anomalies": (5, self._anomalies),
            "funding": (15, self._funding),
            "N225": (60, lambda: self._apac("N225")),
            "KS11": (60, lambda: self._apac("KS11")),
            "TWII": (60, lambda: self._apac("TWII")),
        }

    def _tdx_client(self, section: str) -> TdxClient:
        if section not in self._mainland:
            self._mainland[section] = TdxClient.from_hosts(timeout=3, probe_hosts=False)
        return self._mainland[section]

    def release_client(self, name: str) -> None:
        # Each connected TdxClient keeps a runtime thread ticking even when idle.
        client = self._mainland.pop(name, None)
        if client is not None:
            request("close", client.close)

    @contextmanager
    def _one_off_client(self, name: str) -> Iterator[TdxClient]:
        try:
            yield self._tdx_client(name)
        finally:
            self.release_client(name)

    def _mac_client(self, section: str) -> MacClient:
        if section not in self._mac:
            self._mac[section] = MacClient(timeout=3)
        return self._mac[section]

    def _external_client(self, section: str) -> ExTdxClient:
        if section not in self._external:
            self._external[section] = ExTdxClient(timeout=3)
        return self._external[section]

    def close(self) -> None:
        for client in (
            *self._mainland.values(),
            *self._mac.values(),
            *self._external.values(),
        ):
            request("close", client.close)
        self._mainland.clear()
        self._mac.clear()
        self._external.clear()

    def _index_quotes(self) -> MarketUpdate | None:
        quotes = domestic_quotes(self._tdx_client("index quotes"))
        if not quotes:
            return None
        # The snapshot exposes a raw time without a documented encoding or date.
        feed = market_feed(datetime.now(SHANGHAI))
        for quote in quotes:
            quote.feed = feed
        return MarketUpdate(index_quotes=quotes)

    async def stream_index_quotes(
        self, stop: asyncio.Event, deadline: float
    ) -> AsyncGenerator[MarketUpdate | None, None]:
        indexes = {symbol: (name, market) for symbol, name, market in DOMESTIC_INDEXES}
        async with aclosing(live_quotes(list(indexes), deadline, stop=stop)) as updates:
            async for records in updates:
                feed = market_feed(datetime.now(SHANGHAI))
                quotes = [
                    quote_from_refresh(row, *indexes[row.full_code], feed)
                    for row in records
                ]
                yield MarketUpdate(index_quotes=quotes) if quotes else None

    def _shanghai_funding(self) -> MarketUpdate:
        client = self._mac_client("Shanghai funding")
        fields = [FieldBit.MAIN_NET_AMOUNT, FieldBit.MAIN_BUY_NET_AMOUNT]
        quotes = request(
            "Shanghai funding",
            lambda: client.get_stock_quotes([(1, SHANGHAI_INDEX[2:])], fields=fields),
        )
        if not quotes:
            return MarketUpdate(shanghai_funding=None)
        amounts = quotes[0].fields
        main_net = amounts.get(FieldBit.MAIN_NET_AMOUNT.field_name)
        main_buy_net = amounts.get(FieldBit.MAIN_BUY_NET_AMOUNT.field_name)
        return MarketUpdate(
            shanghai_funding=FlowValues(
                main_net=main_net
                if main_net is not None and isfinite(main_net)
                else None,
                main_buy_net=main_buy_net
                if main_buy_net is not None and isfinite(main_buy_net)
                else None,
            )
        )

    def _breadth_counts(self) -> MarketUpdate | None:
        client = self._tdx_client("breadth counts")
        summary = request("market statistics", client.helpers.market_stat)
        if summary is None:
            return None
        feed = market_feed(datetime.now(SHANGHAI))
        return MarketUpdate(
            breadth_counts=BreadthCounts(
                feed=feed,
                up=summary.up_count,
                down=summary.down_count,
                flat=summary.neutral_count,
            )
        )

    def _market_history(self) -> MarketUpdate:
        try:
            return self._read_market_history()
        finally:
            self._market_history_loaded.set()

    def _read_market_history(self) -> MarketUpdate:
        client = self._tdx_client("market history")
        bars = request(
            "market minute bars",
            lambda: self._minute_bars.read(client, MARKET_INDEX, count=241),
        )
        now = datetime.now(SHANGHAI)
        if not bars:
            self._market_history_state = "failed" if bars is None else "ready"
            update = MarketUpdate(
                phase=trading_phase(now, self._session[0]),
                breadth_points_state=self._market_history_state,
            )
            if self._session[0] is None:
                update.turnover = Turnover(
                    feed=Feed(status="unavailable" if bars is None else "closed")
                )
            return update
        today, previous = latest_session(bars)
        self._market_history_state = "ready"
        last_minute = today[-1].time.astimezone(SHANGHAI)
        previous_date = previous[-1].time.date() if previous else None
        self._session = (last_minute, previous_date)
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
        with self._one_off_client("stock list") as client:
            rows = request("stock list", client.helpers.latest_stock_list)
        if rows is None:
            return None
        return [{"symbol": row.full_code, "name": row.name} for row in rows]

    def read_previous_turnover(self, trade_date: date) -> list[TurnoverPoint] | None:
        cached = self._previous_turnover
        if cached and cached[0] == trade_date:
            return cached[1]
        path = self._cache_dir / "previous-turnover.json" if self._cache_dir else None
        if path:
            try:
                cached_date, points = _previous_series.validate_json(path.read_bytes())
            except (OSError, ValueError):
                pass
            else:
                if cached_date == trade_date and points:
                    self._previous_turnover = trade_date, points
                    return points
        with self._one_off_client("previous turnover") as client:
            series = request(
                "previous turnover",
                lambda: client.bars.get(
                    MARKET_INDEX, period="1min", kind="index", count=500
                ),
            )
        if series is None:
            return None
        older = [
            bar
            for bar in cast(KlineSeries, series).bars
            if bar.time.date() < trade_date
        ]
        if not older:
            return None
        previous_date = max(bar.time.date() for bar in older)
        prior = [bar for bar in older if bar.time.date() == previous_date]
        points = turnover_points([], prior)
        self._previous_turnover = trade_date, points
        if path:
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                temporary = path.with_suffix(".tmp")
                temporary.write_bytes(
                    _previous_series.dump_json(self._previous_turnover)
                )
                temporary.replace(path)
            except OSError:
                log.warning("Could not cache previous turnover", exc_info=True)
        return points

    def _index_charts(self) -> MarketUpdate | None:
        charts = domestic_charts(
            self._tdx_client("index charts"),
            self._mac_client("index charts"),
            datetime.now(SHANGHAI),
            self._minute_bars,
        )
        return MarketUpdate(index_charts=charts) if charts else None

    def _hong_kong(self) -> MarketUpdate:
        quote = hang_seng_tech(self._external_client("Hong Kong"), self._hk_bars)
        update = MarketUpdate(hong_kong=quote)
        if quote.chart_state == "failed":
            update._read_failed = True
            client = self._external.pop("Hong Kong")
            request("close", client.close)
        return update

    def _distribution(self) -> MarketUpdate:
        mac = self._mac_client("distribution")
        quotes = request(
            "A-share distribution",
            lambda: mac.get_stock_quotes_list(
                Category.A,
                count=6_400,
                sort_type=SortType.CODE,
                sort_order=SortOrder.ASC,
                fields=[FieldBit.PRE_CLOSE, FieldBit.CLOSE, FieldBit.VOL],
            ),
        )
        feed = market_feed(datetime.now(SHANGHAI))
        if quotes is None:
            return MarketUpdate(
                breadth_distribution=BreadthDistribution(
                    feed=Feed(status="unavailable")
                )
            )
        complete = {row.market for row in quotes} == {0, 1, 2} and len(quotes) < 6_400
        if not complete:
            feed = feed.model_copy(update={"status": "partial"})
        return MarketUpdate(
            breadth_distribution=BreadthDistribution(
                feed=feed, bins=percent_bins(quotes)
            )
        )

    def _rankings(self) -> MarketUpdate:
        self._market_history_loaded.wait()
        client = self._tdx_client("rankings")
        last_minute, prior_date = self._session
        trade_date = last_minute.date() if last_minute is not None else None
        shares = self._read_free_float(client, trade_date, prior_date)
        return MarketUpdate(
            rankings=ranking(
                self._mac_client("rankings"), client, shares, datetime.now(SHANGHAI)
            )
        )

    def _anomalies(self) -> MarketUpdate | None:
        self._market_history_loaded.wait()
        last_minute, _ = self._session
        if last_minute is None:
            if self._market_history_state == "loading":
                return None
            return MarketUpdate(
                anomalies=Anomalies(
                    feed=Feed(
                        status="unavailable"
                        if self._market_history_state == "failed"
                        else "closed",
                    )
                )
            )
        trade_date = last_minute.date()
        now = datetime.now(SHANGHAI)
        if (
            now.date() != trade_date
            and now.weekday() < 5
            and now.hour < 15
            and (now.hour, now.minute) >= (9, 15)
        ):
            return None
        feed = market_feed(now)
        closed = feed.status == "closed"
        mac = self._mac_client("anomalies")
        events = self.events.read(mac, trade_date, now, closed=closed)
        names = anomaly_stock_names(events)
        anomalies = with_anomaly_quotes(
            self._tdx_client("anomalies"), events, names, feed
        )
        return MarketUpdate(anomalies=anomalies)

    def read_alert_quotes(self, symbols: list[str]) -> list[Quote]:
        with TdxClient.from_hosts(timeout=3, probe_hosts=False) as client:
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
        page = request(
            "anomaly history",
            lambda: read_stock_history(
                self._mac_client("older anomalies"), trade_date, offsets
            ),
        )
        if page is None or not page.items:
            return page
        now = datetime.now(SHANGHAI)
        page.feed = market_feed(
            now,
            datetime.combine(
                trade_date, time.fromisoformat(page.items[0].time), SHANGHAI
            ),
        )
        feed = market_feed(now)
        with self._one_off_client("older anomalies") as client:
            return with_anomaly_quotes(client, page, anomaly_stock_names(page), feed)

    async def read_anomaly_chart(
        self, trade_date: date, symbol: str
    ) -> list[PricePoint] | None:
        if self._anomaly_chart_session != trade_date:
            self._anomaly_chart_cache.clear()
            self._anomaly_chart_session = trade_date
        now = datetime.now(SHANGHAI)
        cached = self._anomaly_chart_cache.get(symbol)
        if cached and (
            (trade_date < now.date() and cached[1]) or monotonic() - cached[0] < 30
        ):
            return cached[1]

        key = trade_date, symbol
        pending = self._anomaly_chart_pending.get(key)
        if pending is None:
            pending = asyncio.create_task(
                self._load_anomaly_chart(
                    trade_date, symbol, cached[1] if cached else []
                )
            )
            self._anomaly_chart_pending[key] = pending
        # One HTTP request can end while others still need this read.
        return await asyncio.shield(pending)

    async def _load_anomaly_chart(
        self, trade_date: date, symbol: str, previous: list[PricePoint]
    ) -> list[PricePoint] | None:
        try:
            points = {point.time: point for point in previous}
            count = 240
            if points:
                last = datetime.combine(
                    trade_date, datetime.strptime(max(points), "%H:%M").time(), SHANGHAI
                )
                count = minute_bar_count(last, datetime.now(SHANGHAI), count)
            series = await asyncio.to_thread(self._read_anomaly_bars, symbol, count)
            if series is None:
                return None
            for bar in series.bars:
                if (
                    bar.time.date() == trade_date
                    and isfinite(bar.close)
                    and bar.close > 0
                ):
                    label = bar.time.strftime("%H:%M")
                    points[label] = PricePoint(time=label, price=bar.close)
            result = [points[label] for label in sorted(points)]
            if self._anomaly_chart_session == trade_date:
                cache = self._anomaly_chart_cache
                if len(cache) >= 300 and symbol not in cache:
                    cache.pop(next(iter(cache)))
                cache[symbol] = monotonic(), result
            return result
        finally:
            self._anomaly_chart_pending.pop((trade_date, symbol))

    @staticmethod
    def _read_anomaly_bars(symbol: str, count: int) -> KlineSeries | None:
        client = TdxClient.from_hosts(timeout=3, pool_size=1, probe_hosts=False)
        try:
            return request(
                "anomaly minute bars",
                lambda: client.bars.get(symbol, period="1min", count=count),
            )
        finally:
            request("close", client.close)

    def _funding(self) -> MarketUpdate | None:
        self._market_history_loaded.wait()
        last_minute, _ = self._session
        if last_minute is None:
            if self._market_history_state == "loading":
                return None
            return MarketUpdate(
                funding=Funding(
                    feed=Feed(
                        status="unavailable"
                        if self._market_history_state == "failed"
                        else "closed",
                    )
                )
            )
        now = datetime.now(SHANGHAI)
        funding = read_funding(last_minute.date(), now)
        if funding is not None and funding.points:
            self._last_funding = funding
            return MarketUpdate(funding=funding)
        cached = self._last_funding
        if (
            cached.feed.as_of is not None
            and cached.feed.as_of.date() == last_minute.date()
        ):
            stale_feed = market_feed(now, cached.feed.as_of)
            if stale_feed.status == "live":
                stale_feed.status = "partial"
            return MarketUpdate(funding=cached.model_copy(update={"feed": stale_feed}))
        return MarketUpdate(funding=funding or Funding(feed=Feed(status="unavailable")))

    def _apac(self, symbol: str) -> MarketUpdate:
        fresh = read_apac_quote(symbol)
        failed = fresh.chart_state == "failed"
        previous = self._apac_quotes.get(symbol)
        if previous and previous.points and failed:
            status = "closed" if previous.feed.status == "closed" else "delayed"
            fresh = previous.model_copy(
                update={"feed": previous.feed.model_copy(update={"status": status})}
            )
        self._apac_quotes[symbol] = fresh
        update = MarketUpdate(
            apac=[
                self._apac_quotes[key]
                for key in ("N225", "KS11", "TWII")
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
