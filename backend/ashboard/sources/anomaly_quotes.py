from eltdx import TdxClient

from ashboard.models import Anomalies, Feed
from ashboard.sources.quotes import make_quote, price_points, request

RECENT_STOCK_LIMIT = 16
EXCHANGES = {"sh": "沪", "sz": "深", "bj": "京"}


def with_anomaly_quotes(
    client: TdxClient, anomalies: Anomalies, feed: Feed
) -> Anomalies:
    names = {}
    for item in anomalies.items:
        if item.kind == "stock":
            names.setdefault(item.symbol, item.name)
        if len(names) == RECENT_STOCK_LIMIT:
            break
    if not names:
        return anomalies

    snapshots = request(
        "anomaly quotes",
        lambda: client.quotes.get_snapshots(list(names), on_missing="skip"),
    )
    if not snapshots:
        return anomalies

    minutes = (
        request(
            "anomaly intraday",
            lambda: client.minutes.today([row.full_code for row in snapshots]),
        )
        or {}
    )
    quotes = {
        row.full_code: make_quote(
            row.full_code,
            names[row.full_code],
            EXCHANGES[row.full_code[:2]],
            last=row.last_price,
            previous=row.pre_close_price,
            points=price_points(minutes.get(row.full_code)),
            feed=feed,
            currency="CNY",
        )
        for row in snapshots
    }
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
