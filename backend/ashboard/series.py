"""Merge ordered series without editing snapshots still in use by subscribers."""

from collections.abc import Callable, Iterable
from datetime import date, datetime

from ashboard.models import (
    BreadthPoint,
    EtfMinute,
    FlowPoint,
    PricePoint,
    TimedPoint,
    TurnoverPoint,
)


def coalesce_series[T, K: (str, int, date, datetime)](
    *layers: Iterable[T],
    key: Callable[[T], K],
    merge: Callable[[T, T], T] | None = None,
) -> list[T]:
    """Lowest priority first. Replace duplicate keys unless a field policy is given."""
    rows: dict[K, T] = {}
    for layer in layers:
        for row in layer:
            stamp = key(row)
            rows[stamp] = merge(rows[stamp], row) if merge and stamp in rows else row
    return [rows[stamp] for stamp in sorted(rows)]


def prefer_present[T: TimedPoint | EtfMinute](old: T, new: T) -> T:
    """Corrections win, including zeroes. Missing fields cannot erase observations."""
    missing = {
        field: value
        for field, value in old
        if value is not None and getattr(new, field) is None
    }
    return new.model_copy(update=missing) if missing else new


def merge_minutes[T: (PricePoint, FlowPoint, BreadthPoint, TurnoverPoint)](
    saved: Iterable[T], current: Iterable[T]
) -> list[T]:
    return coalesce_series(saved, current, key=lambda p: p.time, merge=prefer_present)
