"""Persist recent market snapshots across process restarts."""

import os
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from ashboard.models import Feed, MarketSnapshot

CACHE_DIR = Path(os.environ.get("ASHBOARD_CACHE_DIR", Path.home() / ".cache/ashboard"))
SHANGHAI = ZoneInfo("Asia/Shanghai")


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
        self.directory.mkdir(parents=True, exist_ok=True)
        path = self.directory / f"ashboard-{trade_date.isoformat()}.json"
        temporary = path.with_suffix(".tmp")
        temporary.write_text(snapshot.model_dump_json(), encoding="utf-8")
        os.replace(temporary, path)
        for _, old in self._files(today)[2:]:
            old.unlink()
