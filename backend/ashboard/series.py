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
    if isinstance(old, FlowPoint) and isinstance(new, FlowPoint):
        # A revised market total must never be paired with an earlier CSI 300 snapshot.
        if new.market.main_net != old.market.main_net:
            missing.pop("hs300_net", None)
        if old.index_orders and new.index_orders:
            samples = old.index_orders.copy()
            for symbol, sample in new.index_orders.items():
                if (
                    symbol not in samples
                    or samples[symbol].sampled_at <= sample.sampled_at
                ):
                    samples[symbol] = sample
            missing["index_orders"] = samples
    return new.model_copy(update=missing) if missing else new


def merge_minutes[T: (PricePoint, FlowPoint, BreadthPoint, TurnoverPoint)](
    saved: Iterable[T], current: Iterable[T]
) -> list[T]:
    """合并同一交易日的分钟点，按时间排序，同分钟按 prefer_present 处理修订。"""
    return coalesce_series(saved, current, key=lambda p: p.time, merge=prefer_present)
