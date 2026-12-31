import logging
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, replace
from datetime import date, datetime
from math import isfinite
from typing import cast

from eltdx import TdxClient
from eltdx.models.kline import KlineBar, KlineSeries

from ashboard.calendar import (
    FIRST_BAR,
    MAINLAND_MINUTES,
    OPENING_TIME,
    mainland_bar_time,
    minute_bar_count,
)
from ashboard.instruments import SHANGHAI_INDEX
from ashboard.metrics import upstream
from ashboard.models import MinutePricePoint
from ashboard.series import coalesce_series
from ashboard.sources.totals import (
    MARKET_INDEXES,
    sh_sz_bars,
)

log = logging.getLogger(__name__)

REVIEW_DAYS = 50  # Closed sessions available for snapshot reconstruction.
OFFSET_LOOKBACK = REVIEW_DAYS + 2  # Cover the previous session and a partial day.


@upstream("tdx")
def historical_offset(client: TdxClient, day: date) -> int | None:
    """估算回读目标日的分钟线偏移，预留最近一个可能未收盘的交易日，结果仍需按日筛选。"""
    daily = cast(
        KlineSeries,
        client.bars.get(
            SHANGHAI_INDEX, kind="index", period="day", count=OFFSET_LOOKBACK
        ),
    )
    dates = [bar.time.date() for bar in daily.bars]
    if day not in dates:
        return None
    # The most recent trading day may still be incomplete.
    return max(0, sum(stamp > day for stamp in dates) - 1) * MAINLAND_MINUTES


def session_price_bars(
    bars: Iterable[KlineBar], day: date, symbol: str
) -> Iterator[KlineBar]:
    """只保留指定日期且收盘价有效的分钟线。时间归一化用 normalized_bars。"""
    for bar in bars:
        if bar.time.date() != day:
            continue
        if not isfinite(bar.close) or bar.close <= 0:
            log.warning("eltdx %s %s invalid close=%s", symbol, bar.time, bar.close)
            continue
        yield bar


def normalized_bars(bars: Iterable[KlineBar]) -> list[KlineBar]:
    """归一化内地分钟线结束时间并排序去重，同一时刻保留最后一次修订。"""

    def valid() -> Iterator[KlineBar]:
        for bar in bars:
            stamp = mainland_bar_time(bar.time)
            if stamp is not None:
                yield bar if stamp == bar.time else replace(bar, time=stamp)

    return coalesce_series(valid(), key=lambda bar: bar.time)


def opening_point[T: MinutePricePoint](bar: KlineBar, point: type[T]) -> T | None:
    """仅从首分钟提取开盘价，含竞价的成交额留在原分钟。"""
    if not isfinite(bar.open) or bar.open <= 0:
        return None
    return point(time=OPENING_TIME, price=bar.open, high=bar.open, low=bar.open)


@dataclass(frozen=True, slots=True)
class MinuteRange:
    high: float
    low: float


def extremes(bar: KlineBar) -> MinuteRange:
    """从已校验收盘价的分钟线提取高低价，异常时只采用已知成交价。"""
    high = bar.high if isfinite(bar.high) and bar.high >= bar.close else bar.close
    low = bar.low if isfinite(bar.low) and 0 < bar.low <= bar.close else bar.close
    return MinuteRange(high, low)


def minute_price_points[T: MinutePricePoint](
    bars: Iterable[KlineBar], symbol: str, point: type[T]
) -> list[T]:
    """将单日有序分钟线转为价格曲线。有首根开盘价时补入开盘点。"""
    points: list[T] = []
    for bar in bars:
        label = bar.time.strftime("%H:%M")
        if label == FIRST_BAR and (opening := opening_point(bar, point)):
            points.append(opening)
        amount = bar.amount
        if not isfinite(amount) or amount < 0:
            log.warning("eltdx %s %s invalid amount=%s", symbol, bar.time, amount)
            amount = None
        prices = extremes(bar)
        points.append(
            point(
                time=label,
                price=bar.close,
                high=prices.high,
                low=prices.low,
                amount=amount,
            )
        )
    return points


def read_market_bars(
    client: TdxClient, count: int, *, target: date | None = None
) -> list[KlineBar]:
    """汇总内地市场分钟线。指定目标日期时仅返回完整交易日，否则允许盘中数据。"""
    series = cast(
        dict[str, KlineSeries],
        client.bars.get(
            list(MARKET_INDEXES),
            period="1min",
            kind="index",
            count=count,
        ),
    )
    if any(symbol not in series for symbol in MARKET_INDEXES):
        log.warning(
            "eltdx missing market bars for %s",
            sorted(set(MARKET_INDEXES) - series.keys()),
        )
        return []
    boards = [normalized_bars(series[symbol].bars) for symbol in MARKET_INDEXES]
    if target is None:
        return sh_sz_bars(*boards)
    sessions = [[bar for bar in rows if bar.time.date() == target] for rows in boards]
    result = sh_sz_bars(*sessions)
    return result if len(result) == MAINLAND_MINUTES else []


class MinuteBars:
    def __init__(self) -> None:
        self._bars: dict[str | None, list[KlineBar]] = {}

    def read(
        self, client: TdxClient, symbol: str | None = None, *, count: int
    ) -> list[KlineBar]:
        """增量刷新指数分钟线，省略代码时读取全市场汇总。上游返回空数据时沿用缓存。"""
        previous = self._bars.get(symbol, [])
        requested = count
        if previous:
            last = previous[-1].time
            requested = minute_bar_count(last, datetime.now(last.tzinfo), count)
        if symbol is None:
            fresh = read_market_bars(client, requested)
        else:
            fresh = normalized_bars(
                cast(
                    KlineSeries,
                    client.bars.get(
                        symbol, period="1min", kind="index", count=requested
                    ),
                ).bars
            )
        if not fresh:
            return previous
        bars = coalesce_series(previous, fresh, key=lambda bar: bar.time)[-count:]
        self._bars[symbol] = bars
        return bars
