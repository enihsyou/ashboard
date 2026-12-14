from collections.abc import Mapping
from itertools import batched
from math import isfinite

from eltdx import TdxClient

from ashboard.models import Anomalies, Feed, StockQuote
from ashboard.sources.quotes import actual_turnover, quote_from_snapshot, read_snapshots
from ashboard.sources.totals import MAINLAND_MARKETS, MARKET_PREFIXES

EXCHANGES = {
    prefix: MAINLAND_MARKETS[market] for market, prefix in MARKET_PREFIXES.items()
}


def anomaly_stock_names(anomalies: Anomalies) -> dict[str, str]:
    names: dict[str, str] = {}
    for item in anomalies.items:
        if item.kind == "stock":
            names.setdefault(item.symbol, item.name)
    return names


def stock_quotes(
    client: TdxClient,
    names: dict[str, str],
    feed: Feed,
    shares: Mapping[str, float] | None = None,
) -> dict[str, StockQuote]:
    quotes: dict[str, StockQuote] = {}
    for batch in batched(names, 80):
        for row in read_snapshots(client, batch, "stock quotes"):
            symbol = row.full_code
            quotes[symbol] = quote_from_snapshot(
                StockQuote,
                row,
                names[symbol],
                EXCHANGES[symbol[:2]],
                feed,
                amount=row.amount if isfinite(row.amount) else None,
                actual_turnover_pct=actual_turnover(row.total_hand, shares.get(symbol))
                if shares
                else None,
            )
    return quotes


def with_anomaly_quotes(
    client: TdxClient,
    anomalies: Anomalies,
    feed: Feed,
    shares: Mapping[str, float] | None,
) -> Anomalies:
    names = anomaly_stock_names(anomalies)
    if not names:
        return anomalies

    quotes = stock_quotes(client, names, feed, shares)
    return anomalies.model_copy(
        update={
            "items": [
                item.model_copy(update={"quote": quotes[item.symbol]})
                if item.kind == "stock" and item.symbol in quotes
                else item
                for item in anomalies.items
            ]
        }
    )
