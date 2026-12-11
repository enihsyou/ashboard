from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

SHANGHAI = ZoneInfo("Asia/Shanghai")
CHICAGO = ZoneInfo("America/Chicago")

MAINLAND = (
    (time(9, 15), time(9, 25)),
    (time(9, 30), time(11, 30)),
    (time(13), time(15)),
)
HONG_KONG = ((time(9, 30), time(12)), (time(13), time(16)))
SESSIONS = {
    "Hong Kong": HONG_KONG,
    "N225": ((time(8), time(10, 30)), (time(11, 30), time(14, 30))),
    "KS11": ((time(8), time(14, 30)),),
    "TWII": ((time(9), time(13, 30)),),
}


def market_schedule(name: str, now: datetime) -> tuple[bool, float]:
    zone = CHICAGO if name == "global" else SHANGHAI
    local = now.astimezone(zone)
    windows = []
    # shortcut: exchange holidays are not in the schedule; use exchange calendars when available.
    for offset in range(-1, 9):
        day = local.date() + timedelta(days=offset)
        if name == "global":
            sessions = (
                ((time(17), time(16)),) if day.weekday() in (6, 0, 1, 2, 3) else ()
            )
        else:
            sessions = SESSIONS.get(name, MAINLAND) if day.weekday() < 5 else ()
        for start, end in sessions:
            start_at = datetime.combine(day, start, zone).astimezone(UTC)
            end_day = day + timedelta(days=end <= start)
            end_at = datetime.combine(end_day, end, zone).astimezone(UTC)
            windows.append((start_at, end_at))
    instant = now.astimezone(UTC)
    active = any(start <= instant < end for start, end in windows)
    next_boundary = min(
        point for window in windows for point in window if point > instant
    )
    return active, (next_boundary - instant).total_seconds()
