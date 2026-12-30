import logging
from collections.abc import Sequence
from datetime import datetime
from math import isfinite

from eltdx import MacClient
from eltdx.mac.bitmap import FieldBit, PresetField
from eltdx.mac.enums import Category, SortOrder, SortType
from eltdx.mac.models import MacQuoteField

from ashboard.constants import RANKING_LIMIT, RANKING_PAGE
from ashboard.instruments import MAINLAND_MARKETS, MARKET_PREFIXES, make_quote, security
from ashboard.models import Observation, Rank, Rankings, SecurityQuote
from ashboard.sources.clients import finite_metric, request
from ashboard.sources.totals import market_feed

log = logging.getLogger(__name__)


def ranking(mac: MacClient, now: datetime) -> Observation:
    fields = (
        PresetField.BASIC + FieldBit.AMOUNT + FieldBit.TURNOVER + FieldBit.SPEED_PCT
    )
    top, bottom = (
        request(
            label,
            lambda order=order: mac.get_stock_quotes_list(
                Category.A,
                count=RANKING_PAGE,
                sort_type=SortType.SPEED_PCT,
                sort_order=order,
                fields=fields,
            ),
        )
        for label, order in (
            ("rising speed", SortOrder.DESC),
            ("falling speed", SortOrder.ASC),
        )
    )
    feed = market_feed(now)
    status = (
        feed.state
        if top is not None and bottom is not None
        else "partial"
        if top or bottom
        else "unavailable"
    )
    rising, gainers = rank_quotes(top or [], now, rising=True)
    falling, losers = rank_quotes(bottom or [], now, rising=False)
    rankings = Rankings(
        feed=feed.model_copy(update={"state": status}),
        rising=rising,
        falling=falling,
        rising_state="failed" if top is None else "ready",
        falling_state="failed" if bottom is None else "ready",
    )
    return Observation(rankings=rankings, stocks=gainers | losers)


def rank_quotes(
    rows: Sequence[MacQuoteField],
    now: datetime,
    *,
    rising: bool,
) -> tuple[list[Rank], dict[str, SecurityQuote]]:
    """按涨速正负筛选并重新排序，返回榜单及入榜股票的报价。"""
    candidates: list[tuple[MacQuoteField, float, str]] = []
    for row in rows:
        if row.market not in MAINLAND_MARKETS:
            continue
        speed = row.fields.get("speed_pct")
        if speed is None or not isfinite(speed) or not row.name:
            log.warning(
                "eltdx ranking %s missing name or invalid speed=%s", row.code, speed
            )
            continue
        if (rising and speed <= 0) or (not rising and speed >= 0):
            continue
        candidates.append((row, speed, MARKET_PREFIXES[row.market] + row.code))

    # The source can return rows out of order even with a sort order specified.
    direction = -1 if rising else 1
    candidates.sort(key=lambda candidate: (direction * candidate[1], candidate[2]))
    feed = market_feed(now, now)
    result: list[Rank] = []
    quotes: dict[str, SecurityQuote] = {}
    for row, speed, symbol in candidates[:RANKING_LIMIT]:
        turnover = row.fields.get("turnover")
        amount = row.fields.get("amount")
        result.append(Rank(symbol=symbol, name=row.name, speed_pct=speed))
        quotes[symbol] = make_quote(
            SecurityQuote,
            security(symbol, row.name),
            last=row.fields.get("close"),
            previous=row.fields.get("pre_close"),
            feed=feed,
            amount=finite_metric(symbol, "amount", amount),
            turnover_pct=finite_metric(symbol, "turnover", turnover),
        )
    return result, quotes
