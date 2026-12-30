"""An optional append-only journal of dated series, independent of live state."""

import logging
import os
from datetime import date
from pathlib import Path
from threading import Lock

from pydantic import TypeAdapter

from ashboard.cache_utils import atomic_write
from ashboard.calendar import MAINLAND_MINUTES, MAINLAND_PRICE_POINTS
from ashboard.constants import HISTORY_OPEN_DAYS
from ashboard.models import (
    EtfMinute,
    EtfProduct,
    EtfSeries,
    IndexPriceSeries,
    PriceSeries,
    Series,
    TimedPoint,
    TurnoverPoint,
    TurnoverSeries,
)
from ashboard.series import coalesce_series, prefer_present

_path = os.environ.get(
    "ASHBOARD_HISTORY_DIR", str(Path.home() / ".local/share/ashboard/history")
)
HISTORY_DIR = Path(_path) if _path else None
log = logging.getLogger(__name__)
_entry = TypeAdapter(Series)
_roster = TypeAdapter(dict[str, EtfProduct | str])


def _key(point: TimedPoint | EtfMinute) -> str:
    return f"{point.index:04}" if isinstance(point, EtfMinute) else point.time


def complete_session(chart: Series) -> bool:
    """按内地全天分钟数判断归档长度是否齐全，ETF 还要求各分钟成交额均值齐全。"""
    if isinstance(chart, (PriceSeries, IndexPriceSeries)):
        return len(chart.points) == MAINLAND_PRICE_POINTS
    return len(chart.points) == MAINLAND_MINUTES and (
        not isinstance(chart, EtfSeries) or len(chart.means) == MAINLAND_MINUTES
    )


def merge_series(old: Series | None, new: Series) -> Series:
    """合并同日同标的的归档修订，ETF 保留较长的分钟成交额均值序列。"""
    if not old:
        return new
    if old.kind != new.kind:
        raise ValueError(f"Conflicting series kinds for {new.symbol}")
    points = coalesce_series(old.points, new.points, key=_key, merge=prefer_present)
    merged = new.model_copy(update={"points": points})
    if isinstance(old, EtfSeries) and isinstance(merged, EtfSeries):
        merged.opening = merged.opening or old.opening
        if len(merged.means) < len(old.means):
            merged.means = old.means
    return merged


def _append_delta(path: Path, old: Series | None, merged: Series) -> None:
    known = {_key(p): p for p in old.points} if old else {}
    points = [p for p in merged.points if known.get(_key(p)) != p]
    delta = merged.model_copy(update={"points": points})
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("ab+") as file:
        if file.tell():
            file.seek(-1, 2)
            if file.read(1) != b"\n":
                file.write(b"\n")
        file.write(delta.model_dump_json(exclude_none=True).encode() + b"\n")


class DaySeriesLog:
    def __init__(self, directory: Path | None) -> None:
        self.directory = directory
        self._days: dict[date, dict[str, Series]] = {}
        self._lock = Lock()

    def _day(self, day: date) -> dict[str, Series]:
        if day in self._days:
            return self._days[day]
        if len(self._days) >= HISTORY_OPEN_DAYS:
            self._days.pop(next(iter(self._days)))
        rows: dict[str, Series] = {}
        self._days[day] = rows
        if self.directory:
            path = self.directory / f"series-{day}.jsonl"
            try:
                with path.open("rb") as file:
                    for number, line in enumerate(file, 1):
                        try:
                            chart = _entry.validate_json(line)
                            if chart.trade_date != day:
                                raise ValueError("Wrong trading date")
                            rows[chart.symbol] = merge_series(
                                rows.get(chart.symbol), chart
                            )
                        except ValueError as error:
                            log.warning(
                                "Cannot restore %s line %s: %s", path, number, error
                            )
            except FileNotFoundError:
                pass
            except OSError:
                log.warning("Cannot read %s", path, exc_info=True)
        return rows

    def read(self, day: date) -> dict[str, Series]:
        """读取当日归档的浅拷贝，返回的图表仍与缓存共享。"""
        with self._lock:
            return self._day(day).copy()

    def append(self, charts: list[Series]) -> None:
        """按交易日合并分时数据，启用磁盘归档时只追加变化的点。"""
        with self._lock:
            for chart in charts:
                if not chart.points:
                    continue
                day = chart.trade_date
                rows = self._day(day)
                old = rows.get(chart.symbol)
                if (
                    isinstance(old, EtfSeries)
                    and complete_session(old)
                    and old.floor is not None
                ):
                    continue
                merged = merge_series(old, chart)
                if merged == old:
                    continue
                if self.directory:
                    path = self.directory / f"series-{day}.jsonl"
                    try:
                        _append_delta(path, old, merged)
                    except OSError:
                        log.warning("Cannot append %s", path, exc_info=True)
                        continue
                rows[chart.symbol] = merged

    def etf_roster(self, day: date) -> dict[str, EtfProduct] | None:
        if self.directory:
            path = self.directory / f"etfs-{day}.json"
            try:
                # Earlier archives only recorded the product name.
                rows = _roster.validate_json(path.read_bytes())
                return {
                    key: EtfProduct(name=item) if isinstance(item, str) else item
                    for key, item in rows.items()
                }
            except FileNotFoundError:
                return None
            except OSError, ValueError:
                log.warning("Cannot restore %s", path, exc_info=True)
        return None

    def remember_etfs(self, day: date, names: dict[str, EtfProduct]) -> None:
        if self.directory:
            path = self.directory / f"etfs-{day}.json"
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                atomic_write(path, _roster.dump_json(dict(names)))
            except OSError:
                log.warning("Cannot save %s", path, exc_info=True)

    def turnover(self, day: date) -> list[TurnoverPoint] | None:
        chart = self.read(day).get("turnover")
        if isinstance(chart, TurnoverSeries) and complete_session(chart):
            return chart.points
        return None

    def remember(self, day: date, points: list[TurnoverPoint]) -> None:
        if len(points) == MAINLAND_MINUTES:
            self.append([TurnoverSeries(trade_date=day, points=points)])
