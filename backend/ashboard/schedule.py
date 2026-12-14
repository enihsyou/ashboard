from dataclasses import dataclass
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from ashboard.models import Availability, MarketPhase

SHANGHAI = ZoneInfo("Asia/Shanghai")


@dataclass(frozen=True)
class TradingSession:
    start: time
    end: time


@dataclass(frozen=True)
class MainlandSessions:
    auction: TradingSession
    morning: TradingSession
    afternoon: TradingSession

    @property
    def continuous(self) -> tuple[TradingSession, ...]:
        return self.morning, self.afternoon

    @property
    def sessions(self) -> tuple[TradingSession, ...]:
        return self.auction, *self.continuous


MAINLAND = MainlandSessions(
    auction=TradingSession(time(9, 15), time(9, 25)),
    morning=TradingSession(time(9, 30), time(11, 30)),
    afternoon=TradingSession(time(13), time(15)),
)
HONG_KONG = (TradingSession(time(9, 30), time(12)), TradingSession(time(13), time(16)))
PREWARM_FEEDS = {"index quotes", "index charts", "market history", "breadth counts"}
PREWARM = timedelta(seconds=30)
SESSIONS = {
    "index quotes": MAINLAND.continuous,
    **dict.fromkeys(
        ("breadth counts", "distribution", "index charts"),
        (
            TradingSession(MAINLAND.auction.start, MAINLAND.morning.end),
            MAINLAND.afternoon,
        ),
    ),
    "Hong Kong": HONG_KONG,
    "N225": (
        TradingSession(time(8), time(10, 30)),
        TradingSession(time(11, 30), time(14, 30)),
    ),
    "KS11": (TradingSession(time(8), time(14, 30)),),
    "TWII": (TradingSession(time(9), time(13, 30)),),
}


def auction_snapshot_due(now: datetime) -> bool:
    return (
        now.weekday() < 5
        and MAINLAND.auction.end <= now.time() < MAINLAND.morning.start
    )


def continuous_open(now: datetime) -> datetime:
    start = (
        MAINLAND.morning.start
        if now.time() < MAINLAND.morning.end
        else MAINLAND.afternoon.start
    )
    return datetime.combine(now.date(), start, SHANGHAI)


def _next_session(
    local: datetime, sessions: tuple[TradingSession, ...]
) -> tuple[TradingSession, datetime, datetime]:
    # Sessions are ordered and non-overlapping. Start yesterday for overnight sessions.
    day = local.date() - timedelta(days=1)
    while True:
        if day.weekday() < 5:
            for session in sessions:
                start_at = datetime.combine(day, session.start, SHANGHAI)
                end_at = datetime.combine(
                    day + timedelta(days=session.end <= session.start),
                    session.end,
                    SHANGHAI,
                )
                if local < end_at:
                    return session, start_at, end_at
        day += timedelta(days=1)


def market_schedule(
    name: str, now: datetime, *, prewarm: bool = False
) -> tuple[bool, float]:
    local = now.astimezone(SHANGHAI)
    sessions = SESSIONS.get(name, MAINLAND.sessions)
    session, start, end = _next_session(local, sessions)
    if local >= start:
        return True, (end - local).total_seconds()

    if name == "index quotes" and session == MAINLAND.morning:
        snapshot = datetime.combine(start.date(), MAINLAND.auction.end, SHANGHAI)
        if local < snapshot:
            return False, (snapshot - local).total_seconds()
    if (
        prewarm
        and name in PREWARM_FEEDS
        and session in MAINLAND.continuous
        and local < start - PREWARM
    ):
        return False, (start - PREWARM - local).total_seconds()
    return False, (start - local).total_seconds()


def trading_phase(now: datetime, last_minute: datetime | None) -> MarketPhase:
    clock = now.time()
    if (
        now.weekday() >= 5
        or clock < MAINLAND.auction.start
        or clock >= MAINLAND.afternoon.end
    ):
        return "closed"
    if clock < MAINLAND.morning.start:
        return "preopen"
    if last_minute is None or last_minute.date() != now.date():
        return "unknown"
    return (
        "break" if MAINLAND.morning.end <= clock < MAINLAND.afternoon.start else "open"
    )


def quote_status(
    now: datetime,
    observed: datetime | None,
    sessions: tuple[TradingSession, ...],
    *,
    delayed: bool = False,
) -> Availability:
    if now.weekday() >= 5 or not any(
        session.start <= now.time() < session.end for session in sessions
    ):
        return "closed"
    if observed is None:
        return "partial"
    return "delayed" if delayed or now - observed > timedelta(minutes=2) else "live"
