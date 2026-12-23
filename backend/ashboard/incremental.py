"""Revisions belong to scalar partitions or individual symbols, never point arrays."""

from datetime import date, datetime

from pydantic import TypeAdapter

from ashboard.instruments import DOMESTIC_INDEXES, INDEXES
from ashboard.intraday import SeriesStore
from ashboard.models import (
    BreadthSeries,
    ChartMeta,
    Feed,
    FundingSeries,
    FundingState,
    LoadState,
    MarketPatch,
    MarketState,
    Observation,
    PriceSeries,
    Quote,
    Rankings,
    Series,
    StockQuote,
    TurnoverSeries,
)

patch_adapter = TypeAdapter(MarketPatch)


def _rankings(current: Rankings, incoming: Rankings) -> Rankings:
    retained: dict[str, object] = {}
    for side in ("rising", "falling"):
        if len(getattr(incoming, side)) < len(getattr(current, side)):
            retained[side] = getattr(current, side)
            retained[side + "_state"] = getattr(current, side + "_state")
    if not retained:
        return incoming
    if incoming.feed.state == "live":
        retained["feed"] = incoming.feed.model_copy(update={"state": "partial"})
    return incoming.model_copy(update=retained)


def _stocks(state: MarketState, read: Observation) -> dict[str, StockQuote]:
    rankings = state.rankings
    symbols = {row.symbol for row in (*rankings.rising, *rankings.falling)}
    symbols.update(
        item.symbol for item in state.anomalies.items if item.kind == "stock"
    )
    result = {}
    for symbol in symbols:
        old, new = state.stocks.get(symbol), read.stocks.get(symbol)
        if not old or not new:
            if quote := new or old:
                result[symbol] = quote
            continue
        # Independent collectors can finish out of order. Only rankings carry turnover.
        latest = (
            old
            if old.feed.as_of
            and (not new.feed.as_of or old.feed.as_of > new.feed.as_of)
            else new
        )
        turnover = new.turnover_pct if read.rankings else old.turnover_pct
        result[symbol] = (
            latest
            if latest.turnover_pct == turnover
            else latest.model_copy(update={"turnover_pct": turnover})
        )
    return result


class IncrementalEngine:
    def __init__(self, state: MarketState, series: SeriesStore) -> None:
        self.state = state
        self.series = series
        self.revision = 0
        self._fields: dict[str, int] = {}
        self._entries: dict[str, dict[str, int]] = {
            key: {} for key in ("quotes", "charts", "stocks", "index_funding")
        }

    def _roll(self, day: date) -> MarketState:
        old = self.state
        # Overseas exchanges can be open on a mainland holiday.
        charts = {
            key: meta
            for key, meta in old.charts.items()
            if (key in INDEXES and key not in DOMESTIC_INDEXES)
            or meta.trade_date == day
        }
        self.series.rows = {k: v for k, v in self.series.rows.items() if k in charts}
        quotes = {k: v for k, v in old.quotes.items() if k not in DOMESTIC_INDEXES}
        for entries in self._entries.values():
            entries.clear()
        self._fields.clear()
        return MarketState(
            source=old.source,
            generated_at=old.generated_at,
            trade_date=day,
            quotes=quotes,
            charts=charts,
        )

    def apply(self, read: Observation, now: datetime) -> list[Series]:
        old = self.state
        if read.trade_date and old.trade_date and read.trade_date < old.trade_date:
            return []
        state = (
            self._roll(read.trade_date)
            if read.trade_date and read.trade_date != old.trade_date
            else old.model_copy()
        )
        if read.previous_trade_date:
            state.previous_trade_date = read.previous_trade_date
        if read.phase:
            state.phase = read.phase
        if read.breadth:
            state.breadth = read.breadth
        if read.rankings:
            state.rankings = (
                _rankings(state.rankings, read.rankings)
                if state.trade_date
                else read.rankings
            )
        if read.anomalies:
            state.anomalies = read.anomalies
        if read.rankings or read.anomalies or read.stocks:
            state.stocks = _stocks(state, read)
        if read.index_funding is not None:
            state.index_funding = read.index_funding
        quotes = {q.symbol: q for q in read.quotes}
        changed: list[Series] = []
        charts: dict[str, ChartMeta] = {}

        def chart(
            key: str, feed: Feed, rows: Series | None, status: LoadState = "ready"
        ) -> None:
            previous = state.charts.get(key)
            rev = previous.rev if previous else 0
            if rows is not None and self.series.put(rows):
                rev += 1
                changed.append(rows)
            charts[key] = ChartMeta(
                state=status,
                feed=feed,
                rev=rev,
                trade_date=rows.trade_date if rows else state.trade_date,
            )

        for q in read.charts:
            key = q.symbol
            feed = q.chart_feed or q.feed
            day = feed.as_of.date() if feed.as_of else state.trade_date
            previous = self.series.rows.get(key)
            if key in DOMESTIC_INDEXES:
                if state.trade_date and q.points and day != state.trade_date:
                    continue
                if q.chart_state == "failed" and previous and previous.points:
                    continue
            elif (
                q.feed.state == "unavailable"
                and key in state.quotes
                and (
                    state.quotes[key].price is not None or previous and previous.points
                )
            ):
                continue
            else:
                quotes[key] = Quote(**q.model_dump(include=set(Quote.model_fields)))
            rows = (
                PriceSeries(
                    symbol=key,
                    trade_date=day,
                    points=q.points,
                    previous_close=q.previous_close,
                )
                if day
                else None
            )
            chart(key, feed, rows, q.chart_state)
        if quotes:
            state.quotes = state.quotes | quotes
        day = state.trade_date
        if read.breadth_points is not None or read.breadth_state:
            rows = (
                BreadthSeries(trade_date=day, points=read.breadth_points)
                if day and read.breadth_points is not None
                else None
            )
            chart("breadth", state.breadth.feed, rows, read.breadth_state or "ready")
        if turn := read.turnover:
            chart(
                "turnover",
                turn.feed,
                TurnoverSeries(trade_date=day, points=turn.points) if day else None,
                "failed" if turn.feed.state == "unavailable" else "ready",
            )
        if flow := read.funding:
            state.funding = FundingState(
                feed=flow.feed, source=flow.source, current=flow.current
            )
            chart(
                "funding",
                flow.feed,
                FundingSeries(trade_date=day, points=flow.points) if day else None,
                "failed" if flow.feed.state == "unavailable" else "ready",
            )
        for requested in read.series:
            chart(
                requested.symbol,
                Feed(
                    state="closed" if state.phase == "closed" else "live",
                    as_of=state.stocks[requested.symbol].feed.as_of
                    if requested.symbol in state.stocks
                    else None,
                ),
                requested,
            )
        if charts:
            state.charts = state.charts | charts

        self._record(state, now, bool(read.alerts))
        return changed

    def _record(self, state: MarketState, now: datetime, alerts: bool) -> None:
        old = self.state
        revision = self.revision + 1
        dirty = old.trade_date != state.trade_date
        for field in (
            "previous_trade_date",
            "phase",
            "breadth",
            "funding",
            "rankings",
            "anomalies",
        ):
            if getattr(old, field) != getattr(state, field):
                self._fields[field] = revision
                dirty = True
        for field, versions in self._entries.items():
            before, after = getattr(old, field), getattr(state, field)
            if before is after:
                continue
            for key in (
                after.keys()
                if old.trade_date != state.trade_date
                else before.keys() | after.keys()
            ):
                if before.get(key) != after.get(key):
                    versions[key] = revision
                    dirty = True
        if dirty:
            state.generated_at = now
            self._fields["generated_at"] = revision
            self.state = state
        if dirty or alerts:
            self.revision = revision

    def since(self, revision: int) -> MarketPatch:
        fields = {
            key: getattr(self.state, key)
            for key, rev in self._fields.items()
            if rev > revision
        }
        for field, versions in self._entries.items():
            values = getattr(self.state, field)
            changed = {
                key: values.get(key) for key, rev in versions.items() if rev > revision
            }
            if changed:
                fields[field] = changed
        return patch_adapter.validate_python(fields)
