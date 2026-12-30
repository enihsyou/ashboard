from datetime import date, datetime

from ashboard.calendar import MAINLAND
from ashboard.constants import MINUTE
from ashboard.models import BreadthPoint, Observation


class LimitHistory:
    """Only the service event loop writes the minute cache."""

    def __init__(self, day: date | None, points: list[BreadthPoint]):
        self.day = day
        self.retry_at = 0.0
        self.values = {p.time: p.limits for p in points if p.limits is not None}

    def apply(
        self, update: Observation, points: list[BreadthPoint], now: datetime
    ) -> bool:
        """就地补齐本次采集的涨跌停家数，返回是否仍需回填当前分钟以外的缺口。"""
        counts = update.breadth
        minute = None
        if self.day == now.date() and MAINLAND.is_open(now):
            minute = (now + MINUTE).strftime("%H:%M")
        if minute and counts and counts.limits is not None:
            self.values[minute] = counts.limits
            if update.breadth_points is None and points and points[-1].time == minute:
                last = points[-1]
                if last.limits != counts.limits:
                    update.breadth_points = [
                        *points[:-1],
                        last.model_copy(update={"limits": counts.limits}),
                    ]
                return False
        if update.breadth_points is None:
            return False
        missing = False
        for point in update.breadth_points:
            key = point.time
            if key in self.values:
                point.limits = self.values[key]
            elif key != minute:
                missing = True
        return missing
