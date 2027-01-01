"""Restore the current market and its public charts across restarts."""

import logging
import os
from datetime import date, datetime
from pathlib import Path
from typing import Annotated

from pydantic import BaseModel, Field

from ashboard.cache_utils import atomic_write
from ashboard.calendar import SHANGHAI, previous_trading_day
from ashboard.models import Feed, MarketState, Series

log = logging.getLogger(__name__)
CACHE_DIR = Path(os.environ.get("ASHBOARD_CACHE_DIR", Path.home() / ".cache/ashboard"))


def _mark_delayed(feed: Feed | None) -> None:
    if feed and feed.state not in {"loading", "unavailable"}:
        feed.state = "delayed"


def _restore(snapshot: MarketState) -> None:
    # This object was just deserialized. Preserve the original observation times.
    snapshot.phase = "unknown"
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


class CachedMarket(BaseModel):
    """当前看板的一致快照，分时曲线只随缓存保存，不进入 SSE。"""

    state: MarketState
    series: dict[str, Annotated[Series, Field(discriminator="kind")]]


def _current(day: date | None) -> bool:
    today = datetime.now(SHANGHAI).date()
    return day == today or day == previous_trading_day(today)


class SnapshotCache:
    def __init__(self, directory: Path) -> None:
        self.path = directory / "market.json"

    def load(self, source: str) -> CachedMarket | None:
        """恢复同来源的当前或上一交易日行情，保留各市场曲线自己的交易日。"""
        try:
            cached = CachedMarket.model_validate_json(self.path.read_bytes())
        except FileNotFoundError:
            return None
        except (OSError, ValueError) as error:
            log.warning("Cannot read %s snapshot %s: %s", source, self.path, error)
            return None
        state = cached.state
        if state.source != source or not _current(state.trade_date):
            return None
        _restore(state)
        series: dict[str, Series] = {}
        for key, meta in state.charts.items():
            line = cached.series.get(key)
            if line is not None and line.trade_date == meta.trade_date:
                series[key] = line
            else:
                meta.state = "loading"
        cached.series = series
        return cached

    def store(self, cached: CachedMarket) -> None:
        """原子替换单份缓存，避免重启时读到不同版本的快照与分时。"""
        if _current(cached.state.trade_date):
            atomic_write(self.path, cached.model_dump_json().encode())
