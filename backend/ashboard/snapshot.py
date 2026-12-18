from datetime import date

from pydantic import MISSING

from ashboard.models import (
    Breadth,
    Feed,
    MarketSnapshot,
    MarketUpdate,
    Quote,
    StockQuote,
)
from ashboard.sources.overseas import APAC_SYMBOLS


def _from_session(feed: Feed | None, session: date) -> bool:
    return feed is not None and feed.as_of is not None and feed.as_of.date() == session


def _with_chart(quote: Quote, chart: Quote) -> Quote:
    return quote.model_copy(
        update={
            "points": chart.points,
            "chart_state": chart.chart_state,
            "chart_feed": chart.chart_feed,
        }
    )


def _merge_indexes(
    snapshot: MarketSnapshot, update: MarketUpdate, order: tuple[str, ...]
) -> tuple[list[Quote], MarketUpdate]:
    indexes = {quote.symbol: quote for quote in snapshot.indexes}
    accepted: list[Quote] = []
    day = update.trade_date if update.trade_date is not MISSING else snapshot.trade_date
    for chart in update.index_charts:
        # A chart read can finish after the opening auction has advanced the session.
        if (
            day
            and chart.points
            and not _from_session(chart.chart_feed, date.fromisoformat(day))
        ):
            continue
        previous = indexes.get(chart.symbol)
        if chart.chart_state == "failed" and previous and previous.points:
            continue
        accepted.append(chart)
        indexes[chart.symbol] = _with_chart(previous, chart) if previous else chart
    # Subscribers must replay exactly the charts accepted into the snapshot.
    if len(accepted) != len(update.index_charts):
        update = update.model_copy(update={"index_charts": accepted})
    for quote in update.index_quotes:
        previous = indexes.get(quote.symbol)
        indexes[quote.symbol] = _with_chart(quote, previous) if previous else quote
    if update.hong_kong is not MISSING:
        previous = indexes.get(update.hong_kong.symbol)
        if (
            previous
            and (previous.points or previous.price is not None)
            and update.hong_kong.feed.status == "unavailable"
        ):
            update = update.model_copy()
            update.model_fields_set.discard("hong_kong")
        else:
            indexes[update.hong_kong.symbol] = update.hong_kong
    ordered = [indexes.pop(symbol) for symbol in order if symbol in indexes]
    return [*ordered, *indexes.values()], update


def _merge_breadth(current: Breadth, update: MarketUpdate) -> Breadth:
    changed: dict[str, object] = {}
    if update.breadth_counts is not MISSING:
        changed.update(update.breadth_counts)
    if update.breadth_points is not MISSING:
        changed["points"] = update.breadth_points
    if update.breadth_points_state is not MISSING:
        changed["points_state"] = update.breadth_points_state
    return current.model_copy(update=changed) if changed else current


def _merge_stocks(
    snapshot: MarketSnapshot, update: MarketUpdate
) -> dict[str, StockQuote]:
    rankings = snapshot.rankings if update.rankings is MISSING else update.rankings
    anomalies = snapshot.anomalies if update.anomalies is MISSING else update.anomalies
    symbols = {row.symbol for row in (*rankings.rising, *rankings.falling)}
    symbols.update(item.symbol for item in anomalies.items if item.kind == "stock")
    quotes = {}
    for symbol in symbols:
        old = snapshot.stock_quotes.get(symbol)
        new = update.stock_quotes.get(symbol)
        if not old or not new:
            if quote := new or old:
                quotes[symbol] = quote
            continue
        # The two collectors finish independently. Only the MAC ranking has turnover.
        latest = (
            old
            if old.feed.as_of
            and (not new.feed.as_of or old.feed.as_of > new.feed.as_of)
            else new
        )
        turnover = old.turnover_pct if update.rankings is MISSING else new.turnover_pct
        quotes[symbol] = (
            latest
            if latest.turnover_pct == turnover
            else latest.model_copy(update={"turnover_pct": turnover})
        )
    return quotes


def merge_update(
    snapshot: MarketSnapshot, update: MarketUpdate, index_order: tuple[str, ...]
) -> tuple[MarketSnapshot, MarketUpdate]:
    if update.trade_date is not MISSING and snapshot.trade_date not in {
        None,
        update.trade_date,
    }:
        session = date.fromisoformat(update.trade_date)
        indexes: list[Quote] = []
        for quote in snapshot.indexes:
            if quote.symbol.startswith(("sh", "sz")):
                fresh = Quote(
                    symbol=quote.symbol,
                    name=quote.name,
                    market=quote.market,
                    currency=quote.currency,
                )
                if _from_session(quote.chart_feed, session):
                    fresh = _with_chart(fresh, quote)
                quote = fresh
            indexes.append(quote)
        changed_session: dict[str, object] = {
            "indexes": indexes,
            "index_funding": None,
            "stock_quotes": {},
            "previous_trade_date": None,
        }
        for field in ("breadth", "turnover", "funding", "rankings"):
            section = getattr(snapshot, field)
            if not _from_session(section.feed, session):
                changed_session[field] = type(section)()
        if snapshot.anomalies.trade_date != update.trade_date:
            changed_session["anomalies"] = type(snapshot.anomalies)()
        snapshot = snapshot.model_copy(update=changed_session)
    # After rollover, compare each side only with this session's best coverage.
    # Publish the same rows to subscribers as we keep in the cached snapshot.
    if snapshot.trade_date and update.rankings is not MISSING:
        current, incoming = snapshot.rankings, update.rankings
        retained: dict[str, object] = {}
        if len(incoming.rising) < len(current.rising):
            retained["rising"] = current.rising
            retained["rising_state"] = current.rising_state
        if len(incoming.falling) < len(current.falling):
            retained["falling"] = current.falling
            retained["falling_state"] = current.falling_state
        if retained:
            if incoming.feed.status == "live":
                retained["feed"] = incoming.feed.model_copy(
                    update={"status": "partial"}
                )
            update = update.model_copy(
                update={"rankings": incoming.model_copy(update=retained)}
            )
    fields = update.model_fields_set & MarketSnapshot.model_fields.keys()
    changed = {field: getattr(update, field) for field in fields}
    if (
        update.rankings is not MISSING
        or update.anomalies is not MISSING
        or update.stock_quotes
    ):
        quotes = _merge_stocks(snapshot, update)
        changed["stock_quotes"] = quotes
        update = update.model_copy(
            update={
                "stock_quotes": {
                    key: quote
                    for key, quote in quotes.items()
                    if snapshot.stock_quotes.get(key) is not quote
                }
            }
        )
    if update.apac is not MISSING:
        apac = {q.symbol: q for q in snapshot.apac}
        apac.update((q.symbol, q) for q in update.apac)
        changed["apac"] = [apac[key] for key in APAC_SYMBOLS if key in apac]
    if update.index_quotes or update.index_charts or update.hong_kong is not MISSING:
        changed["indexes"], update = _merge_indexes(snapshot, update, index_order)
    breadth = _merge_breadth(snapshot.breadth, update)
    if breadth is not snapshot.breadth:
        changed["breadth"] = breadth
    return snapshot.model_copy(update=changed), update
