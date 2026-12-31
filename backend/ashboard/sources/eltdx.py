import logging
from dataclasses import replace
from datetime import date, datetime
from functools import partial
from time import monotonic

from ashboard.calendar import SHANGHAI, market_schedule, trading_phase
from ashboard.constants import MINUTE
from ashboard.history import DaySeriesLog
from ashboard.instruments import APAC_SYMBOLS, DOMESTIC_INDEXES
from ashboard.metrics import upstream_op
from ashboard.models import (
    Anomalies,
    Feed,
    FlowPoint,
    Funding,
    FundingSeries,
    FundingState,
    Observation,
)
from ashboard.scheduler import Collector
from ashboard.series import merge_minutes
from ashboard.sources.anomaly_quotes import anomaly_stock_names, security_quotes
from ashboard.sources.clients import MarketPools
from ashboard.sources.eastmoney import read_dashboard_flow
from ashboard.sources.live_quotes import stream_index_quotes
from ashboard.sources.overseas import read_apac_quote
from ashboard.sources.queries import MarketQueries
from ashboard.sources.quotes import (
    domestic_charts,
    domestic_quotes,
    index_funding,
)
from ashboard.sources.rankings import ranking
from ashboard.sources.session import SessionState
from ashboard.sources.totals import breadth_counts, market_feed

MAINLAND_INTERVAL = 5  # Seconds.
OVERSEAS_INTERVAL = 30
FUNDING_INTERVAL = 20
ANOMALY_INTERVAL = 2.5

log = logging.getLogger("uvicorn.error")
source_log = logging.getLogger(__name__)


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
                stream=partial(stream_index_quotes, self.session.history),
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
            "rankings": Collector(MAINLAND_INTERVAL, self._rankings),
            "anomalies": Collector(ANOMALY_INTERVAL, self._anomalies),
            "funding": Collector(FUNDING_INTERVAL, self._funding),
            **{
                symbol: Collector(OVERSEAS_INTERVAL, partial(self._apac, symbol))
                for symbol in APAC_SYMBOLS
            },
        }

    def preconnect(self, name: str) -> None:
        """为指定采集器提前建立所需连接，停采时用 release_client 释放。"""
        started = monotonic()
        if name != "index funding":
            with self.pools.tdx.borrow(name) as client:
                client.connect()
        if name in {"index funding", "index charts"}:
            with upstream_op("preconnect"), self.pools.mac.borrow(name) as mac:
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
        """取消所有采集器的连接保活。仅停用一个采集器时用 release_client。"""
        self.pools.release()

    def _index_quotes(self) -> Observation | None:
        now = datetime.now(SHANGHAI)
        # The snapshot exposes a raw time without a documented encoding or date.
        with self.pools.tdx.borrow("index quotes") as client:
            quotes = domestic_quotes(client, market_feed(now))
        if not quotes:
            source_log.warning(
                "eltdx returned no index quotes for %s", DOMESTIC_INDEXES
            )
            return None
        failed = len(quotes) < len(DOMESTIC_INDEXES) or any(
            quote.price is None for quote in quotes
        )
        return Observation(quotes=quotes, failed=failed)

    def _index_funding(self) -> Observation:
        with self.pools.mac.borrow("index funding") as client:
            return Observation(index_funding=index_funding(client))

    def _breadth_counts(self) -> Observation | None:
        with self.pools.tdx.borrow("breadth counts") as client:
            counts = breadth_counts(client, datetime.now(SHANGHAI))
        return Observation(breadth=counts) if counts else None

    def _market_history(self) -> Observation:
        try:
            with self.pools.tdx.borrow("market history") as client:
                update = self.session.history.read(
                    client, self.session.minute_bars, datetime.now(SHANGHAI)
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
        return Observation(charts=charts) if charts else None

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
            events, alerts, waves = self.session.events.read(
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
            quotes = security_quotes(client, anomaly_stock_names(events), feed)
        return Observation(anomalies=events, stocks=quotes, alerts=alerts, waves=waves)

    def _previous_flow(self, day: date) -> list[FlowPoint]:
        cached = self.session.last_funding
        if cached.state.feed.as_of and cached.state.feed.as_of.date() == day:
            return cached.points
        saved = self.queries.archive.read(day).get("funding")
        return saved.points if isinstance(saved, FundingSeries) else []

    def _funding(self) -> Observation | None:
        trade_date, _ = self.session.history.session_dates()
        if trade_date is None:
            if self.session.history.empty_status is None:
                return None
            return Observation(
                funding=Funding(
                    state=FundingState(
                        feed=Feed(state=self.session.history.empty_status)
                    )
                )
            )
        now = datetime.now(SHANGHAI)
        funding = read_dashboard_flow(trade_date, now, self.session.pending_orders)
        if trade_date != self.session.history.dates[0]:
            return None
        if funding is not None and funding.points:
            funding.points = merge_minutes(
                self._previous_flow(trade_date), funding.points
            )
            self.session.last_funding = funding
            return Observation(funding=funding)
        cached = self.session.last_funding
        as_of = cached.state.feed.as_of
        if as_of and as_of.date() == trade_date:
            stale_feed = market_feed(now, as_of)
            if stale_feed.state == "live":
                stale_feed.state = "partial"
            state = cached.state.model_copy(update={"feed": stale_feed})
            return Observation(funding=Funding(state=state, points=cached.points))
        return Observation(
            funding=funding
            or Funding(state=FundingState(feed=Feed(state="unavailable")))
        )

    def _apac(self, symbol: str) -> Observation:
        chart = read_apac_quote(symbol)
        if chart.chart_state != "failed":
            self.session.apac_quotes[symbol] = chart
            return Observation(charts=[chart])

        if previous := self.session.apac_quotes.get(symbol):
            chart = previous
            if previous.quote.feed.state != "closed":
                feed = previous.quote.feed.model_copy(update={"state": "delayed"})
                chart = replace(
                    previous, quote=previous.quote.model_copy(update={"feed": feed})
                )
        return Observation(charts=[chart], failed=True)
