from datetime import date, datetime

from ashboard.calendar import MAINLAND
from ashboard.constants import MINUTE
from ashboard.models import BreadthPoint, Observation


class LimitHistory:
    """Only the service event loop writes the minute cache."""

    def __init__(self, day: date | None, points: list[BreadthPoint]):
        self.day = day
        self.retry_at = 0.0
        self.values = {
            p.time: (p.limit_up, p.limit_down)
            for p in points
            if p.limit_up is not None and p.limit_down is not None
        }

    def apply(
        self, update: Observation, points: list[BreadthPoint], now: datetime
    ) -> bool:
        """就地补齐本次采集的涨跌停家数，返回是否仍需回填当前分钟以外的缺口。"""
        counts = update.breadth
        minute = None
        if self.day == now.date() and MAINLAND.is_open(now):
            minute = (now + MINUTE).strftime("%H:%M")
        if (
            minute
            and counts is not None
            and counts.limit_up is not None
            and counts.limit_down is not None
        ):
            value = counts.limit_up, counts.limit_down
            self.values[minute] = value
            if points and points[-1].time == minute:
                last = points[-1]
                if (last.limit_up, last.limit_down) != value:
                    update.breadth_points = [
                        *points[:-1],
                        last.model_copy(
                            update={"limit_up": value[0], "limit_down": value[1]}
                        ),
                    ]
            return False
        if update.breadth_points is None:
            return False
        missing = False
        for point in update.breadth_points:
            key = point.time
            if key in self.values:
                point.limit_up, point.limit_down = self.values[key]
            elif key != minute:
                missing = True
        return missing
