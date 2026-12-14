from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from ashboard.models import Availability, MarketPhase

SHANGHAI = ZoneInfo("Asia/Shanghai")

MAINLAND = (
    (time(9, 15), time(9, 25)),
    (time(9, 30), time(11, 30)),
    (time(13), time(15)),
)
HONG_KONG = ((time(9, 30), time(12)), (time(13), time(16)))
# Allow the opening auction match to reach the quote servers before taking a snapshot.
AUCTION_SNAPSHOT = time(9, 25, 5)
AUCTION_FEEDS = {"index quotes", "breadth counts", "distribution"}
PREWARM_FEEDS = {"index quotes", "index charts", "market history", "breadth counts"}
PREWARM = timedelta(seconds=30)
SESSIONS = {
    **dict.fromkeys(AUCTION_FEEDS, MAINLAND[1:]),
    "Hong Kong": HONG_KONG,
    "N225": ((time(8), time(10, 30)), (time(11, 30), time(14, 30))),
    "KS11": ((time(8), time(14, 30)),),
    "TWII": ((time(9), time(13, 30)),),
}


def auction_snapshot_due(now: datetime) -> bool:
    return now.weekday() < 5 and AUCTION_SNAPSHOT <= now.time() < MAINLAND[1][0]


def continuous_open(now: datetime) -> datetime:
    start = MAINLAND[1][0] if now.time() < MAINLAND[1][1] else MAINLAND[2][0]
    return datetime.combine(now.date(), start, SHANGHAI)


def market_schedule(
    name: str, now: datetime, *, prewarm: bool = False
) -> tuple[bool, float]:
    local = now.astimezone(SHANGHAI)
    sessions = SESSIONS.get(name, MAINLAND)
    # Sessions are ordered and non-overlapping. Start yesterday for overnight sessions.
    day = local.date() - timedelta(days=1)
    while True:
        if day.weekday() < 5:
            for start, end in sessions:
                start_at = datetime.combine(day, start, SHANGHAI)
                if local < start_at:
                    if name in AUCTION_FEEDS and start == MAINLAND[1][0]:
                        snapshot = datetime.combine(day, AUCTION_SNAPSHOT, SHANGHAI)
                        if local < snapshot:
                            return False, (snapshot - local).total_seconds()
                    if (
                        prewarm
                        and name in PREWARM_FEEDS
                        and (start, end) in MAINLAND[1:]
                        and local < start_at - PREWARM
                    ):
                        return False, (start_at - PREWARM - local).total_seconds()
                    return False, (start_at - local).total_seconds()
                end_at = datetime.combine(
                    day + timedelta(days=end <= start), end, SHANGHAI
                )
                if local < end_at:
                    return True, (end_at - local).total_seconds()
        day += timedelta(days=1)


def trading_phase(now: datetime, last_minute: datetime | None) -> MarketPhase:
    auction, morning, afternoon = MAINLAND
    clock = now.time()
    if now.weekday() >= 5 or clock < auction[0] or clock >= afternoon[1]:
        return "closed"
    if clock < morning[0]:
        return "preopen"
    if last_minute is None or last_minute.date() != now.date():
        return "unknown"
    return "break" if morning[1] <= clock < afternoon[0] else "open"


def quote_status(
    now: datetime,
    observed: datetime | None,
    sessions: tuple[tuple[time, time], ...],
    *,
    delayed: bool = False,
) -> Availability:
    if now.weekday() >= 5 or not any(
        start <= now.time() < end for start, end in sessions
    ):
        return "closed"
    if observed is None:
        return "partial"
    return "delayed" if delayed or now - observed > timedelta(minutes=2) else "live"
