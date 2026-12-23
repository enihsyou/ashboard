from itertools import batched

from eltdx import TdxClient

from ashboard.constants import QUOTE_BATCH
from ashboard.instruments import security
from ashboard.models import Anomalies, Feed, StockQuote
from ashboard.sources.clients import finite_metric
from ashboard.sources.quotes import quote_from_snapshot, read_snapshots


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
) -> dict[str, StockQuote]:
    quotes: dict[str, StockQuote] = {}
    for batch in batched(names, QUOTE_BATCH):
        for row in read_snapshots(client, batch, "stock quotes"):
            symbol = row.full_code
            quotes[symbol] = quote_from_snapshot(
                StockQuote,
                row,
                security(symbol, names[symbol]),
                feed,
                amount=finite_metric(symbol, "amount", row.amount),
            )
    return quotes
