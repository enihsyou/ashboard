from __future__ import annotations

import logging
from collections.abc import AsyncGenerator
from concurrent.futures import ThreadPoolExecutor
from contextlib import aclosing
from datetime import date, datetime

from eltdx.api.quotes import QuoteApi
from eltdx.models.quote import CategoryQuoteRecord

from ashboard.calendar import (
    SHANGHAI,
)
from ashboard.constants import (
    DISTRIBUTION_LIMIT,
    DISTRIBUTION_PAGE,
    DISTRIBUTION_WORKERS,
    TURNOVER_BARS,
)
from ashboard.history import DaySeriesLog
from ashboard.instruments import (
    MAINLAND_MARKETS,
    make_quote,
    security,
)
from ashboard.models import (
    AnomalyPage,
    BreadthDistribution,
    BreadthPoint,
    SecurityRef,
    StockQuote,
    TurnoverPoint,
)
from ashboard.sources.anomaly_quotes import (
    anomaly_stock_names,
    stock_quotes,
)
from ashboard.sources.clients import MarketPools, request
from ashboard.sources.live_quotes import live_quotes
from ashboard.sources.minute_bars import read_market_bars
from ashboard.sources.stock_series import StockSeriesPool
from ashboard.sources.totals import (
    LIMIT_INDEXES,
    limit_points,
    market_feed,
    percent_distribution,
    turnover_points,
)
from ashboard.sources.unusual import latest_event_time, read_stock_history

log = logging.getLogger("uvicorn.error")
source_log = logging.getLogger(__name__)


class MarketQueries:
    """On-demand reads share connections, never a collector's session gate."""

    def __init__(self, pools: MarketPools, archive: DaySeriesLog | None = None) -> None:
        self.pools = pools
        self.archive = archive or DaySeriesLog(None)
        self.stocks = StockSeriesPool(pools)

    def read_limits(self) -> list[BreadthPoint]:
        with self.pools.tdx.borrow() as client:
            series = request(
                "limit counts", lambda: client.minutes.today(list(LIMIT_INDEXES))
            )
        return limit_points(series) if series else []

    def read_stock_list(self) -> list[SecurityRef] | None:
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
            result.append(
                SecurityRef(symbol=row.full_code, name=row.name, kind="stock")
            )
        if not result:
            source_log.warning("eltdx stock catalog returned no named securities")
        return result

    def read_turnover(self, trade_date: date) -> list[TurnoverPoint] | None:
        cached = self.archive.turnover(trade_date)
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
        self.archive.remember(trade_date, points)
        return points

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
            feed.state = "partial"
        return percent_distribution(quotes, feed)

    def read_stock_quotes(self, symbols: list[str]) -> list[StockQuote]:
        with self.pools.tdx.borrow() as client:
            now = datetime.now(SHANGHAI)
            quotes = stock_quotes(
                client, {symbol: symbol for symbol in symbols}, market_feed(now, now)
            )
            return list(quotes.values())

    async def stream_stock_quotes(
        self, symbols: list[str], deadline: float
    ) -> AsyncGenerator[list[StockQuote], None]:
        async with aclosing(live_quotes(symbols, deadline)) as updates:
            async for records in updates:
                now = datetime.now(SHANGHAI)
                feed = market_feed(now, now)
                yield [
                    make_quote(
                        StockQuote,
                        security(row.full_code, row.full_code),
                        last=row.last_price,
                        previous=row.last_close_price,
                        feed=feed,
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
