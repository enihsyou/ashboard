import logging
from collections.abc import AsyncGenerator
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from math import inf
from time import monotonic

from eltdx.api.quotes import QuoteApi
from eltdx.models.quote import CategoryQuoteRecord

from ashboard.cache import CACHE_DIR
from ashboard.cache_utils import SingleFlightCache
from ashboard.calendar import SHANGHAI, market_schedule
from ashboard.instruments import MAINLAND_MARKETS
from ashboard.metrics import upstream, upstream_op
from ashboard.models import (
    AnomalyPage,
    BreadthDistribution,
    SecurityQuote,
    SecurityRef,
    TurnoverPoint,
    UpDownCount,
)
from ashboard.sources.anomaly_quotes import anomaly_stock_names, security_quotes
from ashboard.sources.clients import MarketPools, request
from ashboard.sources.instrument_series import InstrumentSeriesPool
from ashboard.sources.minute_bars import read_market_bars
from ashboard.sources.price_profile import PriceProfiles
from ashboard.sources.security_quotes import SecurityQuotePool
from ashboard.sources.totals import (
    LIMIT_INDEXES,
    limit_points,
    market_feed,
    percent_distribution,
    turnover_points,
)
from ashboard.sources.unusual import latest_event_time, read_stock_history

DISTRIBUTION_LIMIT = 6_400
DISTRIBUTION_PAGE = 80
DISTRIBUTION_WORKERS = 4
TURNOVER_BARS = 500
QUOTE_CAPACITY = 1_000
QUOTE_TTL = 3  # Seconds during active sessions.

log = logging.getLogger(__name__)


class MarketQueries:
    """On-demand reads share connections, never a collector's session gate."""

    def __init__(self, pools: MarketPools) -> None:
        self.pools = pools
        self._turnover = SingleFlightCache[date, list[TurnoverPoint]]("turnover", 1)
        self._snapshots = SingleFlightCache[str, SecurityQuote](
            "stock_quotes", QUOTE_CAPACITY
        )
        self.series = InstrumentSeriesPool(pools, CACHE_DIR / "stock-minutes")
        self.profiles = PriceProfiles(CACHE_DIR / "price-profile")
        self.quotes = SecurityQuotePool()

    @upstream_op("limits")
    def read_limits(self) -> dict[str, UpDownCount]:
        with self.pools.tdx.borrow() as client:
            series = request(
                "limit counts",
                lambda: client.minutes.today(list(LIMIT_INDEXES)),
                source="tdx",
            )
        return limit_points(series) if series else {}

    @upstream_op("stock_catalog")
    def read_stock_list(self) -> list[SecurityRef] | None:
        with self.pools.tdx.borrow() as client:
            rows = request("stock list", client.helpers.latest_stock_list, source="tdx")
        if rows is None:
            return None
        result = []
        for row in rows:
            if row.market_id not in MAINLAND_MARKETS:
                continue
            if not row.name:
                log.warning("eltdx stock catalog: missing name for %s", row.full_code)
                continue
            result.append(
                SecurityRef(symbol=row.full_code, name=row.name, kind="stock")
            )
        if not result:
            log.warning("eltdx stock catalog returned no named securities")
        return result

    def read_turnover(self, trade_date: date) -> list[TurnoverPoint] | None:
        """仅缓存上一交易日的完整成交额，供实时看板同期对比。"""
        rows = self._turnover.get_many(
            [trade_date], self._load_turnover, ttl=lambda _: inf, reuse_previous=False
        )
        return rows.get(trade_date)

    @upstream_op("turnover")
    def _load_turnover(
        self, missing: dict[date, list[TurnoverPoint] | None]
    ) -> dict[date, list[TurnoverPoint]]:
        (trade_date,) = missing
        with self.pools.tdx.borrow() as client:
            prior = request(
                "daily turnover",
                lambda: read_market_bars(client, TURNOVER_BARS, target=trade_date),
                source="tdx",
            )
        return {trade_date: turnover_points(prior)} if prior else {}

    def read_distribution(self) -> BreadthDistribution:
        """分页汇总沪深 A 股涨跌幅，缺少任一市场或达到读取上限时标为部分数据。"""
        quotes: list[CategoryQuoteRecord] = []
        with (
            self.pools.tdx.borrow() as client,
            ThreadPoolExecutor(DISTRIBUTION_WORKERS) as pool,
        ):
            # Last and previous close share a scale, so skip loading price decimals.
            assert client.transport is not None
            api = QuoteApi(client.transport)

            @upstream_op("distribution")
            @upstream("tdx")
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
            feed.state = "partial"
        return percent_distribution(quotes, feed)

    def read_security_quotes(self, symbols: list[str]) -> list[SecurityQuote]:
        """按标的共享股票和 ETF 快照，持续更新用 stream_security_quotes。"""
        if not symbols:
            return []
        active, boundary = market_schedule("security quotes", datetime.now(SHANGHAI))
        # 休市时扣除连接和读取耗时，跨过开盘边界的请求只再保留 1 毫秒。
        opens_at = monotonic() + boundary
        quotes = self._snapshots.get_many(
            symbols,
            self._load_snapshots,
            ttl=lambda _: QUOTE_TTL if active else max(0.001, opens_at - monotonic()),
            reuse_previous=False,
        )
        return [quotes[key] for key in dict.fromkeys(symbols) if key in quotes]

    @upstream_op("stock_quotes")
    def _load_snapshots(
        self, missing: dict[str, SecurityQuote | None]
    ) -> dict[str, SecurityQuote]:
        with self.pools.tdx.borrow() as client:
            now = datetime.now(SHANGHAI)
            return security_quotes(
                client, {symbol: symbol for symbol in missing}, market_feed(now, now)
            )

    def stream_security_quotes(
        self, symbols: list[str], deadline: float
    ) -> AsyncGenerator[list[SecurityQuote]]:
        """共享实时推送，截止时间传入事件循环时钟的绝对秒数。"""
        return self.quotes.subscribe(symbols, deadline)

    @upstream_op("anomaly_history")
    def read_anomaly_history(
        self, trade_date: date, offsets: tuple[int, ...]
    ) -> AnomalyPage | None:
        """按市场游标读取历史异动，附带的股票报价取自当前快照。"""
        with self.pools.mac.borrow() as mac:
            page = request(
                "anomaly history",
                lambda: read_stock_history(mac, trade_date, offsets),
            )
        if page is None:
            return None
        if not page.items:
            return AnomalyPage(anomalies=page)
        now = datetime.now(SHANGHAI)
        page.feed = market_feed(now, latest_event_time(page, trade_date, SHANGHAI))
        feed = market_feed(now, now)
        with self.pools.tdx.borrow() as client:
            quotes = security_quotes(client, anomaly_stock_names(page), feed)
        return AnomalyPage(anomalies=page, stock_quotes=quotes)
