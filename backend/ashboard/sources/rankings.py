from collections.abc import Sequence
from datetime import date, datetime
from io import BytesIO
from math import isfinite
from time import monotonic
from zipfile import BadZipFile, ZipFile

from eltdx import MacClient, TdxClient
from eltdx.exceptions import ResourceFormatError
from eltdx.mac.bitmap import FieldBit, PresetField
from eltdx.mac.enums import Category, SortOrder, SortType
from eltdx.mac.models import MacQuoteField

from ashboard.models import Feed, RankedQuote, Rankings
from ashboard.sources.clients import request
from ashboard.sources.quotes import (
    actual_turnover,
    intraday_feed,
    make_quote,
    price_points,
    read_minutes,
)
from ashboard.sources.totals import MAINLAND_MARKETS, MARKET_PREFIXES, market_feed

STAT_ARCHIVE_LIMIT = 8 * 1024 * 1024


class FreeFloatShares:
    """Rankings refresh the archive. Anomaly reads only use matching cached shares."""

    def __init__(self) -> None:
        self._session: date | None = None
        self._expiry = 0.0
        self._shares: dict[str, float] = {}

    def cached(self, session: date) -> dict[str, float] | None:
        return self._shares if self._session == session else None

    def read(
        self, client: TdxClient, session: date | None, previous: date | None
    ) -> dict[str, float]:
        if session is None:
            return {}
        now = monotonic()
        if session != self._session or now >= self._expiry:
            self._shares = (
                request(
                    "free-float shares",
                    lambda: free_float_shares(client, session, previous),
                )
                or {}
            )
            self._expiry = now + (3_600 if self._shares else 300)
            self._session = session
        return self._shares


def free_float_shares(
    client: TdxClient, session: date, previous_session: date | None
) -> dict[str, float]:
    dates = {session.strftime("%Y%m%d")}
    if previous_session is not None:
        dates.add(previous_session.strftime("%Y%m%d"))

    # Some source archives repeat identical rows. Keep one value and reject conflicting values.
    data = client.resources.download_file("zhb.zip", max_bytes=STAT_ARCHIVE_LIMIT)
    try:
        with ZipFile(BytesIO(data)) as archive:
            entry = archive.getinfo("tdxstat.cfg")
            if entry.file_size > STAT_ARCHIVE_LIMIT:
                raise ResourceFormatError(
                    "TDX free-float statistics file exceeds size limit"
                )
            rows = archive.read(entry).decode("gbk", errors="replace").splitlines()
    except (BadZipFile, KeyError) as error:
        raise ResourceFormatError(
            "TDX statistics archive missing tdxstat.cfg"
        ) from error

    values: dict[str, tuple[str, float]] = {}
    for row in rows:
        parts = row.split("|")
        if len(parts) <= 11 or parts[0] not in {"0", "1"} or parts[4] not in dates:
            continue
        try:
            shares = float(parts[11]) * 10_000
        except ValueError:
            continue
        if not isfinite(shares) or shares <= 0:
            continue
        key = MARKET_PREFIXES[int(parts[0])] + parts[1].strip()
        selected_date, selected_shares = values.get(key, ("", 0))
        if selected_date < parts[4]:
            values[key] = (parts[4], shares)
        elif selected_date == parts[4] and selected_shares != shares:
            values[key] = (parts[4], 0)
    return {symbol: shares for symbol, (_, shares) in values.items() if shares > 0}


def ranking(
    mac: MacClient, client: TdxClient, shares: dict[str, float], now: datetime
) -> Rankings:
    fields = PresetField.BASIC + PresetField.VOLUME + FieldBit.SPEED_PCT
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
    return Rankings(
        feed=feed.model_copy(update={"status": status}),
        rising=rank_quotes(client, top or [], shares, now, feed, rising=True),
        falling=rank_quotes(client, bottom or [], shares, now, feed, rising=False),
        rising_state="failed" if top is None else "ready",
        falling_state="failed" if bottom is None else "ready",
    )


def rank_quotes(
    client: TdxClient,
    rows: Sequence[MacQuoteField],
    shares: dict[str, float],
    now: datetime,
    feed: Feed,
    *,
    rising: bool,
) -> list[RankedQuote]:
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
    result: list[RankedQuote] = []
    for row, speed, symbol in candidates[:5]:
        minutes = read_minutes(client, symbol)
        points = price_points(minutes)
        free_float = shares.get(symbol)
        lots = float(row.fields.get("vol", 0))
        amount = float(row.fields.get("amount", 0))
        result.append(
            make_quote(
                RankedQuote,
                symbol,
                row.name or row.code,
                MAINLAND_MARKETS[row.market],
                last=float(row.fields.get("close", 0)),
                previous=float(row.fields.get("pre_close", 0)),
                points=points,
                chart_state="failed" if minutes is None else "ready",
                feed=feed,
                chart_feed=intraday_feed(
                    now,
                    minutes.trading_date if minutes else None,
                    points,
                    loaded=minutes is not None,
                ),
                speed_pct=speed,
                amount=amount if isfinite(amount) else None,
                actual_turnover_pct=actual_turnover(lots, free_float),
                currency="CNY",
            )
        )
    return result
