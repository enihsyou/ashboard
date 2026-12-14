"""Separate the public chart transport from the collector's complete snapshots."""

import asyncio
from datetime import date
from hashlib import blake2s
from secrets import token_bytes
from time import monotonic

from eltdx.exceptions import EltdxError
from fastapi import HTTPException
from pydantic import MISSING
from pydantic_core import to_json

from ashboard.models import (
    BreadthIntraday,
    MarketSnapshot,
    MarketUpdate,
    PriceIntraday,
    Quote,
)
from ashboard.sources.quotes import DOMESTIC_INDEXES
from ashboard.sources.review import review

INDEXES = {symbol for symbol, _, _ in DOMESTIC_INDEXES}
_reviews: dict[date, tuple[float, MarketSnapshot]] = {}
_review_lock = asyncio.Lock()
_cursor_key = token_bytes(16)


def with_cursor(
    chart: PriceIntraday | BreadthIntraday, cursor: str | None
) -> PriceIntraday | BreadthIntraday:
    if not chart.points:
        return chart

    # The last minute can still change. Only fingerprint points the client keeps.
    def fingerprint(count: int) -> str:
        prefix = to_json(
            (chart.kind, chart.symbol, chart.trade_date, chart.points[:count])
        )
        digest = blake2s(prefix, key=_cursor_key, digest_size=12).hexdigest()
        return f"{count}.{digest}"

    last = len(chart.points) - 1
    chart.cursor = fingerprint(last)
    if not cursor:
        return chart
    size = cursor.partition(".")[0]
    if len(size) > len(str(last)) or not size.isdecimal():
        return chart
    count = int(size)
    if cursor == chart.cursor or (count < last and cursor == fingerprint(count)):
        chart.replace_from = count
        # Narrow the chart so the slice and the assigned field share an element type.
        if isinstance(chart, PriceIntraday):
            chart.points = chart.points[count:]
        else:
            chart.points = chart.points[count:]
    return chart


def complete(snapshot: MarketSnapshot) -> bool:
    return bool(snapshot.indexes) and all(
        quote.points and all(p.leading_value is not None for p in quote.points)
        for quote in snapshot.indexes
    )


async def review_day(day: date) -> MarketSnapshot:
    # A review and its five chart requests share one batch of dated bars.
    async with _review_lock:
        cached = _reviews.get(day)
        if cached and monotonic() < cached[0]:
            return cached[1]
        try:
            result = await asyncio.to_thread(review, day)
        except (EltdxError, OSError, ValueError, KeyError, IndexError) as error:
            raise HTTPException(status_code=503) from error
        if result is None:
            raise HTTPException(status_code=404)
        if day not in _reviews and len(_reviews) >= 8:
            _reviews.pop(next(iter(_reviews)))
        _reviews[day] = monotonic() + (3600 if complete(result) else 30), result
        return result


def without_points(quote: Quote) -> Quote:
    return quote.model_copy(update={"points": []}) if quote.symbol in INDEXES else quote


def summary(snapshot: MarketSnapshot) -> MarketSnapshot:
    return snapshot.model_copy(
        update={
            "indexes": [without_points(q) for q in snapshot.indexes],
            "breadth": snapshot.breadth.model_copy(update={"points": []}),
        }
    )


def notification(update: MarketUpdate, previous: MarketSnapshot) -> MarketUpdate:
    # A new observation can revise an existing minute, including its leading line.
    # Compare the actual series, not just the final timestamp.
    if not update.index_charts and update.breadth_points is MISSING:
        return update
    changed = update.model_copy()
    if update.index_charts:
        prior = {q.symbol: q for q in previous.indexes}
        changed.index_charts = [
            without_points(q)
            for q in update.index_charts
            if (old := prior.get(q.symbol)) is None
            or old.chart_state != q.chart_state
            or old.chart_feed != q.chart_feed
            or old.points != q.points
        ]
    if update.breadth_points is not MISSING:
        if update.breadth_points == previous.breadth.points:
            changed.model_fields_set.discard("breadth_points")
        else:
            changed.breadth_points = []
    return changed
