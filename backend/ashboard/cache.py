"""Persist recent market snapshots across process restarts."""

import logging
import os
from datetime import date, datetime
from pathlib import Path

from pydantic import TypeAdapter

from ashboard.cache_utils import atomic_write
from ashboard.calendar import MAINLAND_MINUTES, SHANGHAI
from ashboard.constants import SNAPSHOT_FILES, SNAPSHOT_MAX_AGE, TURNOVER_CACHE_SIZE
from ashboard.history import MinuteLog, Minutes, cached_summary
from ashboard.instruments import DOMESTIC_INDEXES
from ashboard.models import Feed, MarketSnapshot, TurnoverPoint
from ashboard.series import merge_minutes

log = logging.getLogger(__name__)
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
    for quote in (
        *snapshot.indexes,
        *snapshot.apac,
        *snapshot.stock_quotes.values(),
    ):
        _mark_delayed(quote.feed)
        _mark_delayed(quote.chart_feed)
    return snapshot


_daily_series = TypeAdapter(tuple[date, list[TurnoverPoint]])


class TurnoverCache:
    """Completed sessions only. The live series belongs to the market snapshot."""

    def __init__(self, directory: Path | None) -> None:
        self._path = directory / "turnover.json" if directory else None
        self._days: dict[date, list[TurnoverPoint]] = {}

    def load(self, trade_date: date) -> list[TurnoverPoint] | None:
        if trade_date in self._days:
            return self._days[trade_date]
        if self._path is None:
            return None
        try:
            day, points = _daily_series.validate_json(self._path.read_bytes())
        except FileNotFoundError:
            return None
        except (OSError, ValueError) as error:
            log.warning(
                "Cannot read turnover cache %s for %s: %s",
                self._path,
                trade_date,
                error,
            )
            return None
        if day != trade_date:
            return None
        return points if self.remember(day, points) else None

    def remember(self, day: date, points: list[TurnoverPoint]) -> bool:
        if len(points) != MAINLAND_MINUTES:
            if points:
                log.warning(
                    "Skipping incomplete turnover for %s: %d points", day, len(points)
                )
            return False
        if day not in self._days and len(self._days) >= TURNOVER_CACHE_SIZE:
            self._days.pop(next(iter(self._days)))
        self._days[day] = points
        return True

    def store(self, trade_date: date, points: list[TurnoverPoint]) -> None:
        if self.remember(trade_date, points) and self._path is not None:
            try:
                atomic_write(self._path, _daily_series.dump_json((trade_date, points)))
            except OSError:
                log.warning(
                    "Could not cache daily turnover %s for %s",
                    self._path,
                    trade_date,
                    exc_info=True,
                )


class SnapshotCache:
    def __init__(self, directory: Path, history_dir: Path | None = None) -> None:
        self.directory = directory
        self.history_dir = history_dir
        self.minutes: MinuteLog | None = None

    def _files(self, today: date) -> list[tuple[date, Path]]:
        files = []
        for path in self.directory.glob("ashboard-????-??-??.json"):
            try:
                trade_date = date.fromisoformat(path.stem.removeprefix("ashboard-"))
            except ValueError as error:
                log.warning("Invalid snapshot filename %s: %s", path, error)
                continue
            if trade_date <= today and today - trade_date <= SNAPSHOT_MAX_AGE:
                files.append((trade_date, path))
            else:
                try:
                    path.unlink()
                    path.with_suffix(".jsonl").unlink(missing_ok=True)
                except OSError as error:
                    log.warning("Cannot expire snapshot %s: %s", path, error)
        return sorted(files, reverse=True)

    def read_day(self, source: str, day: date) -> MarketSnapshot | None:
        path = self.directory / f"ashboard-{day}.json"
        try:
            snapshot = MarketSnapshot.model_validate_json(path.read_bytes())
        except FileNotFoundError:
            return None
        except (OSError, ValueError) as error:
            log.warning("Cannot read %s snapshot %s: %s", source, path, error)
            return None
        if snapshot.source == source and snapshot.trade_date == day:
            Minutes.read(path.with_suffix(".jsonl")).restore(snapshot)
            if self.history_dir:
                Minutes.read(self.history_dir / f"{day}.jsonl").restore(snapshot)
                for q in [*snapshot.indexes, *snapshot.apac]:
                    if (
                        q.feed.as_of
                        and q.feed.as_of.date() != day
                        and q.symbol not in DOMESTIC_INDEXES
                    ):
                        other = Minutes.read(
                            self.history_dir / f"{q.feed.as_of.date()}.jsonl"
                        ).overseas.get(q.symbol)
                        if other:
                            q.points = merge_minutes(other.points, q.points)
            return snapshot
        return None

    def load(self, source: str) -> MarketSnapshot | None:
        if not self.directory.is_dir():
            return None
        try:
            files = self._files(datetime.now(SHANGHAI).date())
        except OSError as error:
            log.warning("Cannot scan cache %s: %s", self.directory, error)
            return None
        for trade_date, _ in files:
            if snapshot := self.read_day(source, trade_date):
                return _restore(snapshot)
        return None

    def store(self, snapshot: MarketSnapshot) -> None:
        if snapshot.trade_date is None:
            return
        trade_date = snapshot.trade_date
        today = datetime.now(SHANGHAI).date()
        if trade_date > today or today - trade_date > SNAPSHOT_MAX_AGE:
            return
        path = self.directory / f"ashboard-{trade_date}.json"
        if self.history_dir:
            journal = path.with_suffix(".jsonl")
            if self.minutes is None or self.minutes.path != journal:
                self.minutes = MinuteLog(journal)
            snapshot = cached_summary(snapshot, self.minutes)
        atomic_write(path, snapshot.model_dump_json(exclude_defaults=True).encode())
        for _, old in self._files(today)[SNAPSHOT_FILES:]:
            old.unlink()
            old.with_suffix(".jsonl").unlink(missing_ok=True)
