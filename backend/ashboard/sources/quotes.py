import logging
from collections.abc import Sequence
from datetime import date, datetime, time
from math import isfinite
from typing import cast

from eltdx import MacClient, TdxClient
from eltdx.exceptions import ProtocolError
from eltdx.mac.bitmap import FieldBit
from eltdx.mac.models import MacTickChart
from eltdx.models import QuoteSnapshot
from eltdx.models.minute import MinuteSeries

from ashboard.calendar import (
    MAINLAND_MINUTES,
    mainland_label,
    minute_of_day,
    opening_auction,
    trade_minute,
)
from ashboard.instruments import (
    DOMESTIC_INDEXES,
    INDEXES,
    MARKET_PREFIXES,
    SHANGHAI_INDEX,
    Instrument,
    make_quote,
)
from ashboard.metrics import mac_route
from ashboard.models import (
    Feed,
    IndexFunding,
    IndexPricePoint,
    IndexRead,
    Quote,
    SecurityQuote,
)
from ashboard.series import coalesce_series
from ashboard.sources.clients import finite_metric, request
from ashboard.sources.minute_bars import (
    MinuteBars,
    minute_price_points,
    session_price_bars,
)
from ashboard.sources.totals import market_feed

log = logging.getLogger(__name__)


def read_minutes(client: TdxClient, symbol: str) -> MinuteSeries | None:
    return request(
        symbol, lambda: cast(MinuteSeries, client.minutes.today(symbol)), source="tdx"
    )


def index_code(symbol: str) -> tuple[int, str]:
    return (1 if symbol.startswith("sh") else 0, symbol[2:])


def read_index_ticks(mac: MacClient, symbol: str, session: date) -> MacTickChart | None:
    """读取指定日的指数逐笔图，市场或代码不符时关闭连接并抛出协议错误。"""
    market, code = index_code(symbol)
    chart = mac.get_tick_chart(market, code, date=int(session.strftime("%Y%m%d")))
    if chart is not None and (chart.market, chart.code) != (market, code):
        request("close", mac.close)
        raise ProtocolError(
            f"MAC tick_chart symbol mismatch: expected={(market, code)}, actual={(chart.market, chart.code)}"
        )
    if chart is not None:
        mac_route(mac, symbol)
    return chart


def price_points(data: MinuteSeries | None, symbol: str) -> list[IndexPricePoint]:
    """从内地分时数据提取有效价格，同一结束分钟保留最后一条。"""
    if data is None:
        return []
    result = []
    for point in data.points:
        if not isfinite(point.price) or point.price <= 0:
            log.warning(
                "eltdx %s %s invalid price=%s", symbol, point.time_label, point.price
            )
            continue
        if label := mainland_label(point.time_label):
            result.append(
                IndexPricePoint(
                    time=label, price=point.price, high=point.price, low=point.price
                )
            )
    return coalesce_series(result, key=lambda p: p.time)


def read_snapshots(
    client: TdxClient, symbols: Sequence[str], label: str
) -> Sequence[QuoteSnapshot]:
    """批量读取快照，缺失的标的会跳过，调用方按代码匹配结果。"""
    rows = request(
        label,
        lambda: cast(
            Sequence[QuoteSnapshot],
            client.quotes.get_snapshots(symbols, on_missing="skip"),
        ),
        source="tdx",
    )
    if rows is not None and len(rows) < len(symbols):
        missing = set(symbols).difference(row.full_code for row in rows)
        log.warning("eltdx %s missing quotes for %s", label, sorted(missing))
    return rows or ()


def quote_from_snapshot[T: Quote](
    quote_type: type[T],
    row: QuoteSnapshot,
    instrument: Instrument,
    feed: Feed,
    *,
    last: float | None = None,
    **kwargs,
) -> T:
    """从快照生成报价，可覆盖最新价。订阅推送的昨收字段不同，请用 quote_from_refresh。"""
    price = row.last_price if last is None else last
    # 撮合前证券快照以零表示尚无成交价，昨收仍然有效。
    if (
        price == 0
        and quote_type is SecurityQuote
        and feed.as_of
        and opening_auction(feed.as_of)
    ):
        price = None
    return make_quote(
        quote_type,
        instrument,
        last=price,
        previous=row.pre_close_price,
        feed=feed,
        **kwargs,
    )


def index_funding(client: MacClient) -> dict[str, IndexFunding]:
    """按市场和代码匹配指数资金，允许缺项。混入未请求的标的时关闭连接并丢弃整批。"""
    fields = [FieldBit.MAIN_NET_AMOUNT, FieldBit.MAIN_BUY_NET_AMOUNT]
    codes = [index_code(symbol) for symbol in DOMESTIC_INDEXES]
    quotes = request(
        "index funding",
        lambda: client.get_stock_quotes(codes, fields=fields),
    )
    if not quotes:
        return {}
    expected = set(codes)
    if any((row.market, row.code) not in expected for row in quotes):
        log.warning(
            "eltdx index funding symbol mismatch: %s",
            [(row.market, row.code) for row in quotes],
        )
        request("close", client.close)
        return {}
    return {
        MARKET_PREFIXES[row.market] + row.code: IndexFunding(
            main_net=finite_metric(
                row.code,
                FieldBit.MAIN_NET_AMOUNT.field_name,
                row.fields.get(FieldBit.MAIN_NET_AMOUNT.field_name),
            ),
            main_buy_net=finite_metric(
                row.code,
                FieldBit.MAIN_BUY_NET_AMOUNT.field_name,
                row.fields.get(FieldBit.MAIN_BUY_NET_AMOUNT.field_name),
            ),
        )
        for row in quotes
    }


def domestic_quotes(client: TdxClient, feed: Feed) -> list[Quote]:
    rows = read_snapshots(client, DOMESTIC_INDEXES, "index quotes")
    by_code = {row.full_code: row for row in rows}
    return [
        # Shenzhen index snapshots can report zero until the opening match.
        quote_from_snapshot(
            Quote,
            row,
            INDEXES[symbol],
            feed,
            last=row.last_price or row.pre_close_price,
        )
        for symbol in DOMESTIC_INDEXES
        if (row := by_code.get(symbol)) is not None
    ]


def intraday_feed(
    now: datetime, session: date | None, points: list[IndexPricePoint], *, loaded: bool
) -> Feed:
    """按分时末点判断图表时效，读取失败与成功但暂无数据分开处理。"""
    if not loaded:
        return Feed(state="unavailable")
    observed = (
        datetime.combine(session, time.fromisoformat(points[-1].time), now.tzinfo)
        if session is not None and points
        else None
    )
    return market_feed(now, observed)


def apply_index_ticks(points: list[IndexPricePoint], chart: MacTickChart) -> None:
    """按分钟结束时间对齐逐笔图，就地补齐已有点缺失的领先值和动量。"""
    # MAC timestamps denote minute starts. Mainland K bars use minute ends.
    ticks = {
        label: tick
        for tick in chart.charts
        if (label := trade_minute(minute_of_day(tick.time)))
    }
    # Archived MAC charts use zero throughout the day for missing momentum.
    has_momentum = any(isfinite(t.momentum) and t.momentum for t in ticks.values())
    for point in points:
        tick = ticks.get(point.time)
        if tick is None:
            continue
        if point.leading_value is None and isfinite(tick.avg) and tick.avg > 0:
            point.leading_value = tick.avg
        if point.momentum is None and has_momentum and isfinite(tick.momentum):
            point.momentum = tick.momentum


def domestic_charts(
    client: TdxClient, mac: MacClient, now: datetime, minute_bars: MinuteBars
) -> list[IndexRead[IndexPricePoint]]:
    indexes: list[IndexRead[IndexPricePoint]] = []
    for symbol in DOMESTIC_INDEXES:
        bars = request(
            symbol,
            lambda symbol=symbol: minute_bars.read(
                client, symbol, count=MAINLAND_MINUTES
            ),
            source="tdx",
        )
        points: list[IndexPricePoint] = []
        session = None
        loaded = bars is not None
        if bars:
            session = bars[-1].time.date()
            points = minute_price_points(
                session_price_bars(bars, session, symbol), symbol, IndexPricePoint
            )
        if symbol == SHANGHAI_INDEX or not points:
            minutes = read_minutes(client, symbol)
            loaded = loaded or minutes is not None
            if not points:
                points = price_points(minutes, symbol)
                session = minutes.trading_date if minutes is not None else None
            if symbol == SHANGHAI_INDEX and minutes is not None:
                # The index uses the protocol's average-price field for 上证领先.
                leading = {
                    label: minute.avg_price
                    for minute in minutes.points
                    if (label := mainland_label(minute.time_label))
                    and minute.avg_price is not None
                    and isfinite(minute.avg_price)
                    and minute.avg_price > 0
                }
                for point in points:
                    point.leading_value = leading.get(point.time)
        if points and session is not None:
            chart = request(
                f"{symbol} intraday momentum",
                lambda symbol=symbol, session=session: read_index_ticks(
                    mac, symbol, session
                ),
            )
            if chart is not None:
                apply_index_ticks(points, chart)
        indexes.append(
            IndexRead(
                quote=make_quote(Quote, INDEXES[symbol]),
                points=points,
                chart_state="ready" if loaded else "failed",
                chart_feed=intraday_feed(now, session, points, loaded=loaded),
            )
        )
    return indexes
