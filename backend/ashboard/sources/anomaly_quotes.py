from datetime import date

from eltdx import TdxClient

from ashboard.models import Anomalies, Feed, PricePoint
from ashboard.sources.quotes import make_quote, price_points, request

RECENT_STOCK_LIMIT = 16
EXCHANGES = {"sh": "沪", "sz": "深", "bj": "京"}


def recent_stock_names(anomalies: Anomalies) -> dict[str, str]:
    names: dict[str, str] = {}
    for item in anomalies.items:
        if item.kind == "stock":
            names.setdefault(item.symbol, item.name)
        if len(names) == RECENT_STOCK_LIMIT:
            break
    return names


def with_anomaly_quotes(
    client: TdxClient, anomalies: Anomalies, names: dict[str, str], feed: Feed
) -> Anomalies:
    if not names:
        return anomalies

    snapshots = request(
        "anomaly quotes",
        lambda: client.quotes.get_snapshots(list(names), on_missing="skip"),
    )
    if not snapshots:
        return anomalies

    quotes = {
        row.full_code: make_quote(
            row.full_code,
            names[row.full_code],
            EXCHANGES[row.full_code[:2]],
            last=row.last_price,
            previous=row.pre_close_price,
            points=[],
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


def anomaly_price_points(
    client: TdxClient, trade_date: date, symbols: tuple[str, ...]
) -> dict[str, list[PricePoint]] | None:
    minutes = request("anomaly intraday", lambda: client.minutes.today(symbols))
    if minutes is None:
        return None
    return {
        symbol: price_points(series)
        for symbol, series in minutes.items()
        if series.trading_date is None or series.trading_date == trade_date
    }
