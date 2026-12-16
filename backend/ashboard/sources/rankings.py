from collections.abc import Sequence
from datetime import datetime
from math import isfinite

from eltdx import MacClient
from eltdx.mac.bitmap import FieldBit, PresetField
from eltdx.mac.enums import Category, SortOrder, SortType
from eltdx.mac.models import MacQuoteField

from ashboard.models import MarketUpdate, Rank, Rankings, StockQuote
from ashboard.sources.clients import request
from ashboard.sources.quotes import make_quote
from ashboard.sources.totals import MAINLAND_MARKETS, MARKET_PREFIXES, market_feed


def ranking(mac: MacClient, now: datetime) -> MarketUpdate:
    fields = (
        PresetField.BASIC + FieldBit.AMOUNT + FieldBit.TURNOVER + FieldBit.SPEED_PCT
    )
    top, bottom = (
        request(
            label,
            lambda order=order: mac.get_stock_quotes_list(
                Category.A,
                count=10,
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
        feed.status
        if top is not None and bottom is not None
        else "partial"
        if top or bottom
        else "unavailable"
    )
    rising, gainers = rank_quotes(top or [], now, rising=True)
    falling, losers = rank_quotes(bottom or [], now, rising=False)
    rankings = Rankings(
        feed=feed.model_copy(update={"status": status}),
        rising=rising,
        falling=falling,
        rising_state="failed" if top is None else "ready",
        falling_state="failed" if bottom is None else "ready",
    )
    return MarketUpdate(rankings=rankings, stock_quotes=gainers | losers)


def rank_quotes(
    rows: Sequence[MacQuoteField],
    now: datetime,
    *,
    rising: bool,
) -> tuple[list[Rank], dict[str, StockQuote]]:
    candidates: list[tuple[MacQuoteField, float, str]] = []
    for row in rows:
        speed = float(row.fields.get("speed_pct", 0))
        if (
            row.market not in MAINLAND_MARKETS
            or not isfinite(speed)
            or (speed <= 0 if rising else speed >= 0)
        ):
            continue
        candidates.append((row, speed, MARKET_PREFIXES[row.market] + row.code))

    # The source can return rows out of order even with a sort order specified.
    direction = -1 if rising else 1
    candidates.sort(key=lambda candidate: (direction * candidate[1], candidate[2]))
    feed = market_feed(now, now)
    result: list[Rank] = []
    quotes: dict[str, StockQuote] = {}
    for row, speed, symbol in candidates[:5]:
        turnover = row.fields.get("turnover")
        amount = float(row.fields.get("amount", 0))
        result.append(Rank(symbol=symbol, name=row.name or row.code, speed_pct=speed))
        quotes[symbol] = make_quote(
            StockQuote,
            symbol,
            row.name or row.code,
            MAINLAND_MARKETS[row.market],
            last=float(row.fields.get("close", 0)),
            previous=float(row.fields.get("pre_close", 0)),
            points=[],
            feed=feed,
            amount=amount if isfinite(amount) else None,
            turnover_pct=turnover
            if turnover is not None and isfinite(turnover)
            else None,
            currency="CNY",
        )
    return result, quotes
