from datetime import datetime, timedelta

from pydantic import MISSING

from ashboard.models import BreadthPoint, MarketUpdate
from ashboard.schedule import MAINLAND


def label(point: BreadthPoint) -> str:
    # The final morning K-line and minute series use different timestamps.
    return "11:30" if point.time == "13:00" else point.time


class LimitHistory:
    """Only the service event loop writes the minute cache."""

    def __init__(self, day: str | None, points: list[BreadthPoint]):
        self.day = day
        self.values = {
            label(p): (p.limit_up, p.limit_down)
            for p in points
            if p.limit_up is not None and p.limit_down is not None
        }

    def apply(
        self, update: MarketUpdate, points: list[BreadthPoint], now: datetime
    ) -> bool:
        counts = update.breadth_counts
        minute = None
        if self.day == now.date().isoformat() and any(
            session.start <= now.time() < session.end for session in MAINLAND.continuous
        ):
            minute = (now + timedelta(minutes=1)).strftime("%H:%M")
        if (
            minute
            and counts is not MISSING
            and counts.limit_up is not None
            and counts.limit_down is not None
        ):
            value = counts.limit_up, counts.limit_down
            self.values[minute] = value
            if points and label(points[-1]) == minute:
                last = points[-1]
                if (last.limit_up, last.limit_down) != value:
                    update.breadth_points = [
                        *points[:-1],
                        last.model_copy(
                            update={"limit_up": value[0], "limit_down": value[1]}
                        ),
                    ]
            return False
        if update.breadth_points is MISSING:
            return False
        missing = False
        for point in update.breadth_points:
            key = label(point)
            if key in self.values:
                point.limit_up, point.limit_down = self.values[key]
            elif key != minute:
                missing = True
        return missing
