"""Executed mainland stock volume, independent of the live quote transport."""

import asyncio
import logging
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from functools import cache
from math import inf, isfinite
from pathlib import Path
from typing import cast

from eltdx import TdxClient
from eltdx.models import TradePage
from pydantic import TypeAdapter

from ashboard.cache_utils import HistoryFiles, SingleFlightCache
from ashboard.calendar import MAINLAND, profile_slot
from ashboard.constants import (
    PROFILE_CACHE_DAYS,
    PROFILE_WORKERS,
)
from ashboard.instruments import price_decimals
from ashboard.metrics import upstream_op
from ashboard.models import PriceDay, VolumeCandle
from ashboard.sources.clients import ClientPool, request, tdx_client

log = logging.getLogger(__name__)
MILLI_PER_TICK = 1000 // 10 ** price_decimals("stock")
type DayKey = tuple[str, date, float, float]
slot_for = cache(profile_slot)


def aggregate(key: DayKey, page: TradePage | None) -> PriceDay:
    """按分价时段保留每笔成交手数，价格键以分计。标的、日期或总量校验失败时整日作废。"""
    symbol, day, close, expected = key
    if page is None or not page.ticks:
        return PriceDay(date=day, close=close, state="missing")
    invalid = PriceDay(date=day, close=close, state="mismatch")
    if page.full_code != symbol or page.trading_date != day:
        log.warning("Unexpected trade history for %s %s", symbol, day)
        return invalid

    cells: defaultdict[int, dict[int, list[int]]] = defaultdict(dict)
    total = 0
    for trade in page.actual_trades:
        if trade.is_after_hours_fixed_price or trade.volume == 0:
            continue
        slot = slot_for(trade.time_minutes)
        price, remainder = divmod(trade.price_milli, MILLI_PER_TICK)
        if slot is None or price <= 0 or remainder or trade.volume < 0:
            log.warning("Invalid trade at %s %s %s", symbol, day, trade.time_label)
            return invalid
        # Keep prints separate so a filter can exclude small trades within one cell.
        cells[price].setdefault(slot, []).append(trade.volume)
        total += trade.volume

    # Whole-lot ticks vs a daily float32 share count. Large totals can lose
    # more than half a lot in the wire representation alone.
    tolerance = max(1, 0.5 + expected * 2**-24)
    if not total or abs(total - expected) >= tolerance:
        log.warning(
            "Volume mismatch %s %s: %s vs %s lots", symbol, day, total, expected
        )
        return invalid
    return PriceDay(date=day, close=close, state="ready", cells=cells)


class PriceProfiles:
    def __init__(self, directory: Path | None = None) -> None:
        files = None
        if directory is not None:
            files = HistoryFiles[DayKey, PriceDay](
                lambda key: directory / key[0] / f"{key[1]}.json.gz",
                TypeAdapter(tuple[DayKey, PriceDay]),
                lambda key, row: (
                    row.state == "ready"
                    and row.date == key[1]
                    and row.close == key[2]
                    and bool(row.cells)
                ),
            )
        self._days = SingleFlightCache[DayKey, PriceDay](
            "price_profile", PROFILE_CACHE_DAYS, files
        )
        self._workers = ThreadPoolExecutor(PROFILE_WORKERS, "price-profile")
        self._clients = ClientPool(lambda: tdx_client(pool_size=PROFILE_WORKERS))

    async def read(
        self,
        symbol: str,
        history: list[VolumeCandle],
        index: list[VolumeCandle],
        now: datetime,
        days: int,
    ) -> list[PriceDay]:
        """按已收盘的指数交易日对齐分价数据，保留缺失日期。股票日线须非空且按日期升序。"""
        # Keep missing/suspended dates in their market columns, including the
        # last five sessions. Never extend a short listing into earlier dates.
        dates = [
            bar.date
            for bar in index
            if MAINLAND.is_closed_day(bar.date, now) and bar.date >= history[0].date
        ][-days:]
        candles = {bar.date: bar for bar in history}
        result: dict[date, PriceDay] = {}
        keys: list[DayKey] = []
        for day in dates:
            bar = candles.get(day)
            if bar is None:
                result[day] = PriceDay(date=day, close=None, state="no_bar")
            elif (
                not isfinite(bar.volume_lots)
                or bar.volume_lots < 0
                or not isfinite(bar.close)
                or bar.close <= 0
            ):
                result[day] = PriceDay(date=day, close=None, state="mismatch")
            elif not bar.volume_lots:
                result[day] = PriceDay(date=day, close=bar.close, state="inactive")
            else:
                keys.append((symbol, day, bar.close, bar.volume_lots))

        loop = asyncio.get_running_loop()
        batches = await asyncio.gather(
            *(
                loop.run_in_executor(
                    self._workers, self._batch, keys[i::PROFILE_WORKERS]
                )
                for i in range(min(len(keys), PROFILE_WORKERS))
            )
        )
        for batch in batches:
            result.update((row.date, row) for row in batch.values())
        return [result[day] for day in dates]

    @upstream_op("price_profile")
    def _batch(self, keys: list[DayKey]) -> dict[DayKey, PriceDay]:
        return self._days.get_many(
            keys,
            self._load,
            ttl=lambda row: inf if row.state == "ready" else 0,
            reuse_previous=False,
        )

    def _load(self, missing: dict[DayKey, PriceDay | None]) -> dict[DayKey, PriceDay]:
        with self._clients.borrow() as client:
            return {key: self._read_day(client, key) for key in missing}

    @staticmethod
    def _read_day(client: TdxClient, key: DayKey) -> PriceDay:
        symbol, day, _, _ = key
        page = request(
            f"{symbol} trades {day}",
            lambda: cast(TradePage, client.trades.all_history(symbol, day)),
            source="tdx_trades",
        )
        return aggregate(key, page)
