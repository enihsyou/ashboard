from ashboard.models import Breadth, MarketSnapshot, MarketUpdate, Quote


def _with_chart(quote: Quote, chart: Quote) -> Quote:
    return quote.model_copy(
        update={
            "points": chart.points,
            "chart_state": chart.chart_state,
            "chart_feed": chart.chart_feed,
        }
    )


def _merge_indexes(
    current: list[Quote], update: MarketUpdate, order: tuple[str, ...]
) -> tuple[list[Quote], MarketUpdate]:
    indexes = {quote.symbol: quote for quote in current}
    accepted = []
    for chart in update.index_charts or ():
        previous = indexes.get(chart.symbol)
        if chart.chart_state == "failed" and previous and previous.points:
            continue
        accepted.append(chart)
        indexes[chart.symbol] = _with_chart(previous, chart) if previous else chart
    # Subscribers must replay exactly the charts accepted into the snapshot.
    if update.index_charts and len(accepted) != len(update.index_charts):
        update = update.model_copy(update={"index_charts": accepted})
    for quote in update.index_quotes or ():
        previous = indexes.get(quote.symbol)
        indexes[quote.symbol] = _with_chart(quote, previous) if previous else quote
    if update.hong_kong is not None:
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
    changed = {}
    if counts := update.breadth_counts:
        changed.update({key: getattr(counts, key) for key in type(counts).model_fields})
    if update.breadth_points is not None:
        changed["points"] = update.breadth_points
    if update.breadth_points_state is not None:
        changed["points_state"] = update.breadth_points_state
    if distribution := update.breadth_distribution:
        changed["distribution_feed"] = distribution.feed
        changed["bins"] = distribution.bins
    return current.model_copy(update=changed) if changed else current


def merge_update(
    snapshot: MarketSnapshot, update: MarketUpdate, index_order: tuple[str, ...]
) -> tuple[MarketSnapshot, MarketUpdate]:
    fields = update.model_fields_set & MarketSnapshot.model_fields.keys()
    changed = {field: getattr(update, field) for field in fields}
    if update.index_quotes or update.index_charts or update.hong_kong is not None:
        changed["indexes"], update = _merge_indexes(
            snapshot.indexes, update, index_order
        )
    breadth = _merge_breadth(snapshot.breadth, update)
    if breadth is not snapshot.breadth:
        changed["breadth"] = breadth
    return snapshot.model_copy(update=changed), update
