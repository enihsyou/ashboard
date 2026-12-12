from itertools import batched
from typing import cast

from eltdx import TdxClient
from eltdx.models import QuoteSnapshot

from ashboard.models import Anomalies, Feed, Quote
from ashboard.sources.quotes import make_quote, request

EXCHANGES = {"sh": "沪", "sz": "深", "bj": "京"}


def anomaly_stock_names(anomalies: Anomalies) -> dict[str, str]:
    names: dict[str, str] = {}
    for item in anomalies.items:
        if item.kind == "stock":
            names.setdefault(item.symbol, item.name)
    return names


def stock_quotes(
    client: TdxClient, names: dict[str, str], feed: Feed
) -> dict[str, Quote]:
    quotes = {}
    for batch in batched(names, 80):
        snapshots = cast(
            list[QuoteSnapshot] | None,
            request(
                "stock quotes",
                lambda: client.quotes.get_snapshots(batch, on_missing="skip"),
            ),
        )
        for row in snapshots or []:
            quotes[row.full_code] = make_quote(
                row.full_code,
                names[row.full_code],
                EXCHANGES[row.full_code[:2]],
                last=row.last_price,
                previous=row.pre_close_price,
                points=[],
                feed=feed,
                currency="CNY",
            )
    return quotes


def with_anomaly_quotes(
    client: TdxClient, anomalies: Anomalies, names: dict[str, str], feed: Feed
) -> Anomalies:
    if not names:
        return anomalies

    quotes = stock_quotes(client, names, feed)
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
