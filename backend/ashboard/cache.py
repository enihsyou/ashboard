"""Persist recent market snapshots across process restarts."""

import logging
import os
from datetime import date, datetime, timedelta
from pathlib import Path

from ashboard.cache_utils import atomic_write
from ashboard.calendar import SHANGHAI
from ashboard.intraday import MARKET_SERIES
from ashboard.models import Feed, MarketState

SNAPSHOT_MAX_AGE = timedelta(days=7)
SNAPSHOT_FILES = 2

log = logging.getLogger(__name__)
CACHE_DIR = Path(os.environ.get("ASHBOARD_CACHE_DIR", Path.home() / ".cache/ashboard"))


def _mark_delayed(feed: Feed | None) -> None:
    if feed and feed.state not in {"loading", "unavailable"}:
        feed.state = "delayed"


def _restore(snapshot: MarketState) -> MarketState:
    # This object was just deserialized. Preserve the original observation times.
    snapshot.phase = "unknown"
    # Older snapshots also carried charts opened by individual viewers.
    snapshot.charts = {
        key: meta for key, meta in snapshot.charts.items() if key in MARKET_SERIES
    }
    for section in (
        snapshot.breadth,
        snapshot.funding,
        snapshot.rankings,
        snapshot.anomalies,
    ):
        _mark_delayed(section.feed)
    for quote in (
        *snapshot.quotes.values(),
        *snapshot.stocks.values(),
    ):
        _mark_delayed(quote.feed)
    for chart in snapshot.charts.values():
        _mark_delayed(chart.feed)
    return snapshot


class SnapshotCache:
    def __init__(self, directory: Path) -> None:
        self.directory = directory

    def _files(self, today: date) -> list[tuple[date, Path]]:
        files = []
        for path in self.directory.glob("state-????-??-??.json"):
            try:
                trade_date = date.fromisoformat(path.stem.removeprefix("state-"))
            except ValueError as error:
                log.warning("Invalid snapshot filename %s: %s", path, error)
                continue
            if trade_date <= today and today - trade_date <= SNAPSHOT_MAX_AGE:
                files.append((trade_date, path))
            else:
                try:
                    path.unlink()
                except OSError as error:
                    log.warning("Cannot expire snapshot %s: %s", path, error)
        return sorted(files, reverse=True)

    def read_day(self, source: str, day: date) -> MarketState | None:
        """按来源和交易日读取原始快照。启动时恢复行情用 load。"""
        path = self.directory / f"state-{day}.json"
        try:
            snapshot = MarketState.model_validate_json(path.read_bytes())
        except FileNotFoundError:
            return None
        except (OSError, ValueError) as error:
            log.warning("Cannot read %s snapshot %s: %s", source, path, error)
            return None
        if snapshot.source == source and snapshot.trade_date == day:
            return snapshot
        return None

    def load(self, source: str) -> MarketState | None:
        """启动时清理日期越界的文件，恢复同来源最近的有效快照并调整行情状态。"""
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

    def store(self, snapshot: MarketState) -> None:
        """保存保留期内的快照，写入后清理超龄和超出数量限制的文件。"""
        if snapshot.trade_date is None:
            return
        trade_date = snapshot.trade_date
        today = datetime.now(SHANGHAI).date()
        if trade_date > today or today - trade_date > SNAPSHOT_MAX_AGE:
            return
        path = self.directory / f"state-{trade_date}.json"
        atomic_write(path, snapshot.model_dump_json(exclude_defaults=True).encode())
        for _, old in self._files(today)[SNAPSHOT_FILES:]:
            old.unlink()
