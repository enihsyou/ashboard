from collections import defaultdict
from datetime import date, datetime
from typing import cast

from eltdx.models.kline import KlineBar, KlineSeries

from ashboard.history import HISTORY_DIR, Minutes
from ashboard.models import StockCandle
from ashboard.sources.clients import market_pools
from ashboard.sources.totals import MARKET_INDEXES, breadth_points, sh_sz_bars


def daily_record(day: date, values: list[float]) -> StockCandle:
    return StockCandle(
        date=day,
        open=values[0],
        high=max(values),
        low=min(values),
        close=values[-1],
        volume_lots=0,
        amount=0,
    )


def funding_candles(days: list[date]) -> list[StockCandle]:
    rows = []
    for day in reversed(days):
        points = Minutes.read(HISTORY_DIR / f"{day}.jsonl").funding
        values = {p.time: p.main_net for p in points}
        # Never bridge a gap with an older session.
        if len(values) < 240 or "15:00" not in values:
            break
        rows.append(daily_record(day, [values[t] for t in sorted(values)]))
    return rows[::-1]


def breadth_candles(days: list[date]) -> dict[str, list[StockCandle]]:
    # The server accepts 800 bars per page. Include the forming session.
    boards: dict[str, dict[datetime, KlineBar]] = {key: {} for key in MARKET_INDEXES}
    with market_pools.tdx.borrow() as client:
        for start in range(0, 20 * 240, 800):
            page = cast(
                dict[str, KlineSeries],
                client.bars.get(
                    list(MARKET_INDEXES),
                    kind="index",
                    period="1min",
                    start=start,
                    count=800,
                ),
            )
            for symbol, bars in boards.items():
                bars.update((bar.time, bar) for bar in page[symbol].bars)
    sessions: dict[date, list[KlineBar]] = defaultdict(list)
    for bar in sh_sz_bars(*(list(board.values()) for board in boards.values())):
        sessions[bar.time.date()].append(bar)
    up, down = [], []
    for day in reversed(days):
        points = breadth_points(sessions[day])
        if len(points) != 240:
            break
        up.append(daily_record(day, [point.up for point in points]))
        down.append(daily_record(day, [point.down for point in points]))
    return {"up": up[::-1], "down": down[::-1]}
