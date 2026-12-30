from itertools import batched

from eltdx import TdxClient

from ashboard.constants import QUOTE_BATCH
from ashboard.instruments import security
from ashboard.models import Anomalies, Feed, SecurityQuote
from ashboard.sources.clients import finite_metric
from ashboard.sources.quotes import quote_from_snapshot, read_snapshots


def anomaly_stock_names(anomalies: Anomalies) -> dict[str, str]:
    names: dict[str, str] = {}
    for item in anomalies.items:
        if item.kind == "stock":
            names.setdefault(item.symbol, item.name)
    return names


def security_quotes(
    client: TdxClient,
    names: dict[str, str],
    feed: Feed,
) -> dict[str, SecurityQuote]:
    """按代码分批读取股票和 ETF 快照，沿用调用方提供的名称和行情状态。"""
    quotes: dict[str, SecurityQuote] = {}
    for batch in batched(names, QUOTE_BATCH):
        for row in read_snapshots(client, batch, "security quotes"):
            symbol = row.full_code
            quotes[symbol] = quote_from_snapshot(
                SecurityQuote,
                row,
                security(symbol, names[symbol]),
                feed,
                amount=finite_metric(symbol, "amount", row.amount),
            )
    return quotes
