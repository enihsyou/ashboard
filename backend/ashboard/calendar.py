"""Market hours in Beijing time, including dated exchange exceptions."""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from ashboard.constants import (
    MINUTE,
    PREWARM,
    PROFILE_INTERVAL,
    QUOTE_DELAY,
    REVISION_BARS,
)
from ashboard.holidays import scheduled_holiday
from ashboard.instruments import HK_INDEX, INDEXES, SessionKey
from ashboard.models import Availability, MarketPhase, SessionChange

SHANGHAI = ZoneInfo("Asia/Shanghai")
SATURDAY = 5
DAY = timedelta(days=1)


def minute_of_day(clock: time) -> int:
    return clock.hour * 60 + clock.minute


def minute_label(minute: int) -> str:
    return f"{minute // 60:02}:{minute % 60:02}"


@dataclass(frozen=True)
class TradingSession:
    start: time
    end: time

    @property
    def minutes(self) -> tuple[int, int]:
        return minute_of_day(self.start), minute_of_day(self.end)


@dataclass(frozen=True)
class MarketClock:
    continuous: tuple[TradingSession, ...]
    auction: TradingSession | None = None

    @property
    def sessions(self) -> tuple[TradingSession, ...]:
        return (self.auction, *self.continuous) if self.auction else self.continuous

    @property
    def close(self) -> time:
        return self.continuous[-1].end

    @property
    def duration(self) -> int:
        return sum(end - start for start, end in self.sessions_minutes())

    def sessions_minutes(
        self, *, include_auction: bool = False
    ) -> list[tuple[int, int]]:
        return [
            s.minutes for s in (self.sessions if include_auction else self.continuous)
        ]

    def is_open(self, now: datetime) -> bool:
        return now.weekday() < SATURDAY and any(
            s.start <= now.time() < s.end for s in self.continuous
        )

    def is_closed_day(self, day: date, now: datetime) -> bool:
        return day < now.date() or (day == now.date() and now.time() >= self.close)

    def contains_minute(self, stamp: datetime) -> bool:
        # The final print belongs to the chart even when new trades have stopped.
        return any(s.start <= stamp.time() <= s.end for s in self.continuous)

    def completed_count(self, day: date, now: datetime) -> int:
        if day != now.date():
            return self.duration if day < now.date() else 0
        minute = minute_of_day(now.time())
        return sum(
            max(0, min(end, minute) - start) for start, end in self.sessions_minutes()
        )


AUCTION = TradingSession(time(9, 15), time(9, 25))
MORNING = TradingSession(time(9, 30), time(11, 30))
AFTERNOON = TradingSession(time(13), time(15))
MAINLAND = MarketClock((MORNING, AFTERNOON), AUCTION)
HONG_KONG = MarketClock(
    (TradingSession(time(9, 30), time(12)), TradingSession(time(13), time(16)))
)
CALENDARS: dict[SessionKey, MarketClock] = {
    "CN": MAINLAND,
    "HK": HONG_KONG,
    "JP": MarketClock(
        (
            TradingSession(time(8), time(10, 30)),
            TradingSession(time(11, 30), time(14, 30)),
        )
    ),
    "KR": MarketClock((TradingSession(time(8), time(14, 30)),)),
    "TW": MarketClock((TradingSession(time(9), time(13, 30)),)),
}
# Quote workers replace only their own market.
observed: dict[SessionKey, tuple[date, MarketClock]] = {}


def hours(key: SessionKey, day: date) -> MarketClock | None:
    base = CALENDARS[key]
    holiday = scheduled_holiday(key, day)
    if holiday and not holiday[1]:
        return None
    actual = observed.get(key)
    if actual and actual[0] == day:
        # A regular template must not reopen a scheduled half-day afternoon.
        if not holiday or actual[1].close <= base.continuous[0].end:
            return actual[1]
    if holiday:
        return MarketClock(base.continuous[:1], base.auction)
    return base


def observe_periods(
    key: SessionKey, latest: datetime, periods: list[dict[str, int]]
) -> None:
    day = latest.date()
    sessions = []
    for period in periods:
        start, end = (
            datetime.strptime(str(period[k]), "%Y%m%d%H%M") for k in ("b", "e")
        )
        if (
            start.date() != day
            or end.date() != day
            or start >= end
            or (sessions and sessions[-1].end > start.time())
        ):
            raise ValueError("invalid or mismatched trading period")
        sessions.append(TradingSession(start.time(), end.time()))
    if sessions:
        clock = MarketClock(tuple(sessions))
        if not clock.contains_minute(latest):
            raise ValueError("latest price outside reported trading periods")
        observed[key] = (day, clock)


def session_changes(day: date) -> dict[str, SessionChange]:
    changes = {}
    for key, base in CALENDARS.items():
        clock = hours(key, day)
        if clock != base:
            holiday = scheduled_holiday(key, day)
            changes[key] = SessionChange(
                day=day,
                sessions=clock.sessions_minutes() if clock else [],
                holiday=holiday[0] if holiday else None,
            )
    return changes


def feed_key(name: str) -> SessionKey:
    index = HK_INDEX if name == "Hong Kong" else INDEXES.get(name)
    return index.session_key if index else "CN"


MAINLAND_MINUTES = MAINLAND.duration
FIRST_BAR = minute_label(minute_of_day(MORNING.start) + 1)
CLOSING_AUCTION_GAP = minute_label(minute_of_day(MAINLAND.close) - 1)
LAST_CONTINUOUS_PRINT = minute_label(minute_of_day(MAINLAND.close) - 2)
MAINLAND_FEEDS = {
    "index quotes",
    "index charts",
    "market history",
    "breadth counts",
    "index funding",
}
# These feeds keep their connection between the opening auction and continuous trading.
OPENING_SESSION = TradingSession(AUCTION.start, MORNING.end)


def _bar_end(clock: time) -> time | None:
    # Only end-stamped mainland bars alias the morning close to the next open.
    if clock == AFTERNOON.start:
        return MORNING.end
    return clock if any(s.start < clock <= s.end for s in MAINLAND.continuous) else None


def order_sample_time(stamp: datetime) -> time | None:
    """Use the last print for each minute, including lunchtime and closing revisions."""
    for session in reversed(MAINLAND.continuous):
        if stamp.time() > session.start:
            return min(stamp.time(), session.end)
    return None


def mainland_bar_time(stamp: datetime) -> datetime | None:
    clock = _bar_end(stamp.time())
    if clock is None:
        return None
    return (
        stamp
        if clock == stamp.time()
        else datetime.combine(stamp.date(), clock, stamp.tzinfo)
    )


def mainland_label(label: str) -> str | None:
    clock = _bar_end(time.fromisoformat(label))
    return clock.strftime("%H:%M") if clock else None


def bar_index(stamp: datetime) -> int | None:
    normalized = mainland_bar_time(stamp)
    return (
        MAINLAND.completed_count(stamp.date(), normalized) - 1 if normalized else None
    )


def profile_slot(minute: int) -> int | None:
    if minute == minute_of_day(AUCTION.end):
        return 0
    if minute == minute_of_day(MAINLAND.close):
        return MAINLAND_MINUTES // PROFILE_INTERVAL + 1
    offset = 0
    for start, end in MAINLAND.sessions_minutes():
        if start <= minute <= end:
            # The last morning print belongs to the bucket ending at 11:30.
            return 1 + (offset + min(minute, end - 1) - start) // PROFILE_INTERVAL
        offset += end - start
    return None


def trade_minute(minute: int) -> str | None:
    # Ticks use minute starts, except for the final print at each session end.
    for start, end in MAINLAND.sessions_minutes():
        if start <= minute <= end:
            return minute_label(min(minute + 1, end))
    return None


def minute_bar_count(
    last: datetime, now: datetime, limit: int, market: MarketClock = MAINLAND
) -> int:
    if last.date() != now.date():
        return limit
    elapsed = market.completed_count(last.date(), now) - market.completed_count(
        last.date(), last
    )
    return min(limit, max(0, elapsed) + REVISION_BARS)


def continuous_open(now: datetime) -> datetime:
    start = MORNING.start if now.time() < MORNING.end else AFTERNOON.start
    return datetime.combine(now.date(), start, SHANGHAI)


def next_weekday(day: date) -> date:
    while day.weekday() >= SATURDAY:
        day += DAY
    return day


def market_schedule(
    name: str, now: datetime, *, prewarm: bool = False
) -> tuple[bool, float]:
    local = now.astimezone(SHANGHAI)
    key = feed_key(name)
    day = next_weekday(local.date())
    while True:
        clock = hours(key, day)
        if clock is None:
            day = next_weekday(day + DAY)
            continue
        sessions = clock.sessions
        if name in MAINLAND_FEEDS:
            sessions = (OPENING_SESSION, *clock.continuous[1:])
        for session in sessions:
            end = datetime.combine(day, session.end, SHANGHAI)
            if local >= end:
                continue
            start = datetime.combine(day, session.start, SHANGHAI)
            if local >= start:
                return True, (end - local).total_seconds()
            if prewarm:
                if (
                    name == "market history"
                    and session.start == AUCTION.start
                    and local < start - MINUTE
                ):
                    start -= MINUTE
                if (
                    name in MAINLAND_FEEDS
                    and session == AFTERNOON
                    and local < start - PREWARM
                ):
                    start -= PREWARM
            return False, (start - local).total_seconds()
        day = next_weekday(day + DAY)


def dated_clock(market: MarketClock, day: date) -> MarketClock | None:
    for key, base in CALENDARS.items():
        if base is market:
            return hours(key, day)
    return market


def trading_phase(
    now: datetime, last_minute: datetime | None, market: MarketClock = MAINLAND
) -> MarketPhase:
    now = now.astimezone(SHANGHAI)
    current = dated_clock(market, now.date())
    if (
        current is None
        or now.weekday() >= SATURDAY
        or not current.sessions[0].start <= now.time() < current.close
    ):
        return "closed"
    if now.time() < current.continuous[0].start:
        return "preopen"
    if last_minute is None or last_minute.astimezone(SHANGHAI).date() != now.date():
        return "unknown"
    return "open" if current.is_open(now) else "break"


def quote_status(
    now: datetime,
    observed: datetime | None,
    market: MarketClock = MAINLAND,
    *,
    delayed: bool = False,
) -> Availability:
    local = now.astimezone(SHANGHAI)
    current = dated_clock(market, local.date())
    if current is None or not current.is_open(local):
        return "closed"
    if observed is None:
        return "partial"
    return "delayed" if delayed or now - observed > QUOTE_DELAY else "live"
