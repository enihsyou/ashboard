"""An optional append-only journal of dated series, independent of live state."""

import logging
import os
from datetime import date
from pathlib import Path
from threading import Lock

from pydantic import TypeAdapter

from ashboard.calendar import MAINLAND_MINUTES
from ashboard.constants import HISTORY_OPEN_DAYS
from ashboard.models import EtfMinute, Series, TimedPoint, TurnoverPoint, TurnoverSeries
from ashboard.series import coalesce_series, prefer_present

_path = os.environ.get(
    "ASHBOARD_HISTORY_DIR", str(Path.home() / ".local/share/ashboard/history")
)
HISTORY_DIR = Path(_path) if _path else None
log = logging.getLogger(__name__)
_entry = TypeAdapter(Series)


def _key(point: TimedPoint | EtfMinute) -> str:
    return f"{point.index:04}" if isinstance(point, EtfMinute) else point.time


def _merge(old: Series | None, new: Series) -> Series:
    if not old:
        return new
    if old.kind != new.kind:
        raise ValueError(f"Conflicting series kinds for {new.symbol}")
    points = coalesce_series(old.points, new.points, key=_key, merge=prefer_present)
    return new.model_copy(update={"points": points})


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
                            rows[chart.symbol] = _merge(rows.get(chart.symbol), chart)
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
        with self._lock:
            return self._day(day).copy()

    def append(self, charts: list[Series]) -> None:
        with self._lock:
            for chart in charts:
                if not chart.points:
                    continue
                day = chart.trade_date
                rows = self._day(day)
                old = rows.get(chart.symbol)
                merged = _merge(old, chart)
                if merged == old:
                    continue
                known = {_key(p): p for p in old.points} if old else {}
                delta = merged.model_copy(
                    update={
                        "points": [p for p in merged.points if known.get(_key(p)) != p]
                    }
                )
                if self.directory:
                    path = self.directory / f"series-{day}.jsonl"
                    try:
                        path.parent.mkdir(parents=True, exist_ok=True)
                        with path.open("ab+") as file:
                            if file.tell():
                                file.seek(-1, 2)
                                if file.read(1) != b"\n":
                                    file.write(b"\n")
                            file.write(
                                delta.model_dump_json(exclude_none=True).encode()
                                + b"\n"
                            )
                    except OSError:
                        log.warning("Cannot append %s", path, exc_info=True)
                        continue
                rows[chart.symbol] = merged

    def turnover(self, day: date) -> list[TurnoverPoint] | None:
        chart = self.read(day).get("turnover")
        if isinstance(chart, TurnoverSeries) and len(chart.points) == MAINLAND_MINUTES:
            return chart.points
        return None

    def remember(self, day: date, points: list[TurnoverPoint]) -> None:
        if len(points) == MAINLAND_MINUTES:
            self.append([TurnoverSeries(trade_date=day, points=points)])
