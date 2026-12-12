"""Persist recent market snapshots across process restarts."""

import logging
import os
from datetime import date, datetime, timedelta
from pathlib import Path

from pydantic import TypeAdapter

from ashboard.models import Feed, MarketSnapshot, TurnoverPoint
from ashboard.schedule import SHANGHAI

CACHE_DIR = Path(os.environ.get("ASHBOARD_CACHE_DIR", Path.home() / ".cache/ashboard"))


def _mark_delayed(feed: Feed | None) -> None:
    if feed and feed.status not in {"loading", "unavailable"}:
        feed.status = "delayed"


def _restore(snapshot: MarketSnapshot) -> MarketSnapshot:
    # This object was just deserialized. Preserve the original observation times.
    snapshot.phase = "unknown"
    for section in (
        snapshot.breadth,
        snapshot.turnover,
        snapshot.funding,
        snapshot.rankings,
        snapshot.anomalies,
    ):
        _mark_delayed(section.feed)
    _mark_delayed(snapshot.breadth.distribution_feed)
    for quote in (
        *snapshot.indexes,
        *snapshot.apac,
        *snapshot.rankings.rising,
        *snapshot.rankings.falling,
        *(item.quote for item in snapshot.anomalies.items if item.quote),
    ):
        _mark_delayed(quote.feed)
        _mark_delayed(quote.chart_feed)
    return snapshot


def _write_json(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_bytes(data)
    temporary.replace(path)


_previous_series = TypeAdapter(tuple[date, list[TurnoverPoint]])


class PreviousTurnoverCache:
    def __init__(self, directory: Path | None) -> None:
        self._path = directory / "previous-turnover.json" if directory else None
        self._cached: tuple[date, list[TurnoverPoint]] | None = None

    def load(self, trade_date: date) -> list[TurnoverPoint] | None:
        if self._cached and self._cached[0] == trade_date:
            return self._cached[1]
        if self._path is None:
            return None
        try:
            day, points = _previous_series.validate_json(self._path.read_bytes())
        except (OSError, ValueError):
            return None
        if day != trade_date or not points:
            return None
        self._cached = day, points
        return points

    def store(self, trade_date: date, points: list[TurnoverPoint]) -> None:
        self._cached = trade_date, points
        if self._path is not None:
            try:
                _write_json(self._path, _previous_series.dump_json(self._cached))
            except OSError:
                logging.getLogger(__name__).warning(
                    "Could not cache previous turnover", exc_info=True
                )


class SnapshotCache:
    def __init__(self, directory: Path) -> None:
        self.directory = directory

    def _files(self, today: date) -> list[tuple[date, Path]]:
        files = []
        for path in self.directory.glob("ashboard-????-??-??.json"):
            try:
                trade_date = date.fromisoformat(path.stem.removeprefix("ashboard-"))
            except ValueError:
                continue
            if trade_date <= today and today - trade_date <= timedelta(days=7):
                files.append((trade_date, path))
            else:
                try:
                    path.unlink()
                except OSError:
                    pass
        return sorted(files, reverse=True)

    def read_day(self, source: str, day: date) -> MarketSnapshot | None:
        path = self.directory / f"ashboard-{day}.json"
        try:
            snapshot = MarketSnapshot.model_validate_json(path.read_bytes())
        except (OSError, ValueError):
            return None
        if snapshot.source == source and snapshot.trade_date == day.isoformat():
            return snapshot
        return None

    def load(self, source: str) -> MarketSnapshot | None:
        if not self.directory.is_dir():
            return None
        try:
            files = self._files(datetime.now(SHANGHAI).date())
        except OSError:
            return None
        for trade_date, _ in files:
            if snapshot := self.read_day(source, trade_date):
                return _restore(snapshot)
        return None

    def store(self, snapshot: MarketSnapshot) -> None:
        if snapshot.trade_date is None:
            return
        trade_date = date.fromisoformat(snapshot.trade_date)
        today = datetime.now(SHANGHAI).date()
        if trade_date > today or today - trade_date > timedelta(days=7):
            return
        path = self.directory / f"ashboard-{trade_date.isoformat()}.json"
        _write_json(path, snapshot.model_dump_json().encode())
        for _, old in self._files(today)[2:]:
            old.unlink()
