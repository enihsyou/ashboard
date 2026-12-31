"""Market hours in Beijing time, including dated exchange exceptions."""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from ashboard.holidays import scheduled_holiday
from ashboard.instruments import INDEXES, SessionKey
from ashboard.models import Availability, MarketPhase, SessionChange

MINUTE = timedelta(minutes=1)
DAY = timedelta(days=1)

SETTLEMENT_DELAY = MINUTE
PREWARM = timedelta(seconds=30)
QUOTE_DELAY = timedelta(minutes=2)
MINUTE_REVISION_BARS = 2  # Refresh the forming minute and the previous close.
PROFILE_INTERVAL = 5  # Minutes per continuous trading bucket.

SHANGHAI = ZoneInfo("Asia/Shanghai")
SATURDAY = 5


def minute_of_day(clock: time) -> int:
    """将北京时间换成从零点起算的分钟数，忽略秒和微秒。"""
    return clock.hour * 60 + clock.minute


def minute_label(minute: int) -> str:
    """将从零点起算的分钟数格式化为 HH:MM。"""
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
        """计算全天连续交易分钟数，扣除竞价和午休。"""
        return sum(end - start for start, end in self.sessions_minutes())

    def sessions_minutes(
        self, *, include_auction: bool = False
    ) -> list[tuple[int, int]]:
        return [
            s.minutes for s in (self.sessions if include_auction else self.continuous)
        ]

    def is_open(self, now: datetime) -> bool:
        """按北京时间判断工作日是否正在连续交易，结束时刻除外。节假日先查 hours。"""
        return now.weekday() < SATURDAY and any(
            s.start <= now.time() < s.end for s in self.continuous
        )

    def is_closed_day(self, day: date, now: datetime) -> bool:
        return day < now.date() or (day == now.date() and now.time() >= self.close)

    def contains_minute(self, stamp: datetime) -> bool:
        """筛选图表时间点，保留各段连续交易的首尾时刻，不检查日期。"""
        # The final print belongs to the chart even when new trades have stopped.
        return any(s.start <= stamp.time() <= s.end for s in self.continuous)

    def completed_count(self, day: date, now: datetime) -> int:
        """统计指定日已走完的连续交易分钟数，过去日期按全天计。"""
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
    """按日期合并市场模板、节假日和上游时段。整日休市返回 None，周末另判。"""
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
    """校验上游北京时间段并按市场记住当日安排。空列表保留原记录。"""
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
    """只返回当天偏离常规时段的市场，空时段表示全天休市。"""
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
    """按指数代码选择交易日历，其他采集任务使用内地日历。"""
    index = INDEXES.get(name)
    return index.session_key if index else "CN"


MAINLAND_MINUTES = MAINLAND.duration
MAINLAND_PRICE_POINTS = MAINLAND_MINUTES + 1
OPENING_TIME = minute_label(minute_of_day(MORNING.start))
FIRST_BAR = minute_label(minute_of_day(MORNING.start) + 1)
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
    """归一化内地分钟线结束时间，13:00 归到 11:30，非交易时段返回 None。"""
    clock = _bar_end(stamp.time())
    if clock is None:
        return None
    return (
        stamp
        if clock == stamp.time()
        else datetime.combine(stamp.date(), clock, stamp.tzinfo)
    )


def mainland_label(label: str) -> str | None:
    """按内地分钟线结束时间整理标签。逐笔成交用 trade_minute。"""
    clock = _bar_end(time.fromisoformat(label))
    return clock.strftime("%H:%M") if clock else None


def bar_index(stamp: datetime) -> int | None:
    """将内地分钟线结束时间映射到从零开始的连续序号，跳过午休。"""
    normalized = mainland_bar_time(stamp)
    return (
        MAINLAND.completed_count(stamp.date(), normalized) - 1 if normalized else None
    )


def profile_slot(minute: int) -> int | None:
    """按零点起算的分钟数分配分价图时段，开盘竞价结果和收盘各占一格。"""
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
    """将逐笔成交所在分钟换成分钟线结束标签，保留每段最后一笔的结束时刻。"""
    # Ticks use minute starts, except for the final print at each session end.
    for start, end in MAINLAND.sessions_minutes():
        if start <= minute <= end:
            return minute_label(min(minute + 1, end))
    return None


def opening_auction(stamp: datetime) -> bool:
    """判断是否处于开盘竞价，含 09:25:00 这一秒返回的撮合快照。"""
    clock = stamp.astimezone(SHANGHAI).time().replace(microsecond=0)
    return AUCTION.start <= clock <= AUCTION.end


def minute_bar_count(last: datetime, now: datetime, limit: int) -> int:
    """计算增量回读根数，含末尾修订窗口，跨日直接取上限。"""
    if last.date() != now.date():
        return limit
    elapsed = MAINLAND.completed_count(last.date(), now) - MAINLAND.completed_count(
        last.date(), last
    )
    return min(limit, max(0, elapsed) + MINUTE_REVISION_BARS)


def continuous_open(now: datetime) -> datetime:
    """返回当天上午或下午的连续交易开始时间，上午收盘起取下午场。"""
    start = MORNING.start if now.time() < MORNING.end else AFTERNOON.start
    return datetime.combine(now.date(), start, SHANGHAI)


def previous_trading_day(day: date) -> date:
    """返回指定日期之前最近的内地交易日，跳过周末和休市日。"""
    day -= DAY
    while day.weekday() >= SATURDAY or hours("CN", day) is None:
        day -= DAY
    return day


def next_weekday(day: date) -> date:
    """从给定日期当天起找首个周一至周五，不排除节假日。"""
    while day.weekday() >= SATURDAY:
        day += DAY
    return day


def market_schedule(
    name: str, now: datetime, *, prewarm: bool = False
) -> tuple[bool, float]:
    """返回采集任务是否活跃及距下一边界的秒数。预热只提前唤醒采集器。"""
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
    """为内置日历查找当日时段，自定义时段原样使用。"""
    for key, base in CALENDARS.items():
        if base is market:
            return hours(key, day)
    return market


def trading_phase(
    now: datetime, last_minute: datetime | None, market: MarketClock = MAINLAND
) -> MarketPhase:
    """判断看板交易阶段，连续交易开始后缺少当日分钟数据时标为未知。"""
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
) -> Availability:
    """按连续交易时段和观测时间判断报价可用性，休市时不检查延迟。"""
    local = now.astimezone(SHANGHAI)
    current = dated_clock(market, local.date())
    if current is None or not current.is_open(local):
        return "closed"
    if observed is None:
        return "partial"
    return "delayed" if now - observed > QUOTE_DELAY else "live"
