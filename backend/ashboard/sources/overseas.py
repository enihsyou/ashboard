import logging
from datetime import datetime

from ashboard.calendar import CALENDARS, SHANGHAI, hours, observe_periods, quote_status
from ashboard.http import PARSE_ERRORS
from ashboard.instruments import HSTECH, INDEXES, Instrument, make_quote
from ashboard.models import Feed, IndexRead, PricePoint, Quote
from ashboard.sources import eastmoney

log = logging.getLogger(__name__)


def secid_for(instrument: Instrument) -> str:
    return "124.HSTECH" if instrument == HSTECH else f"100.{instrument.symbol}"


def _unavailable(instrument: Instrument) -> IndexRead[PricePoint]:
    return IndexRead(
        quote=make_quote(Quote, instrument, feed=Feed(state="unavailable")),
        chart_state="failed",
    )


def read_apac_quote(symbol: str) -> IndexRead[PricePoint]:
    """按当地交易时段筛选境外指数，记录当天上报的时段，只返回最近有效日期的分时。"""
    instrument = INDEXES[symbol]
    secid = secid_for(instrument)
    trends = eastmoney.read_trends(secid)
    if trends is None:
        return _unavailable(instrument)

    key = instrument.session_key
    now = datetime.now(SHANGHAI)
    day = now.date()
    if trends.periods and trends.rows:
        latest = max(stamp for stamp, _ in trends.rows)
        if latest.date() == day:
            try:
                observe_periods(key, latest, trends.periods)
            except PARSE_ERRORS as error:
                log.warning("Ignoring %s trading periods: %s", secid, error)

    regular = CALENDARS[key]
    market = hours(key, day) or regular
    prices = {
        stamp: price
        for stamp, price in trends.rows
        if (market if stamp.date() == day else regular).contains_minute(stamp)
    }
    if not prices:
        log.warning("东方财富分时 %s has no in-session prices", secid)
        return _unavailable(instrument)

    as_of = max(prices)
    return IndexRead(
        quote=make_quote(
            Quote,
            instrument,
            last=prices[as_of],
            previous=trends.previous,
            feed=Feed(state=quote_status(now, as_of, market), as_of=as_of),
        ),
        points=[
            PricePoint(
                time=stamp.strftime("%H:%M"),
                price=price,
                amount=trends.amounts.get(stamp),
            )
            for stamp, price in sorted(prices.items())
            if stamp.date() == as_of.date()
        ],
        chart_state="ready",
    )
