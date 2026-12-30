"""Instrument identity, quotation precision and changes across live and saved data."""

import logging
from dataclasses import dataclass
from datetime import date
from math import isfinite
from re import fullmatch
from typing import Literal

from ashboard.models import (
    IndexPriceSeries,
    IndexRead,
    OverseasPriceSeries,
    Quote,
    SecurityQuote,
)

log = logging.getLogger(__name__)
Kind = Literal["index", "stock", "etf"]
SessionKey = Literal["CN", "HK", "JP", "KR", "TW"]


@dataclass(frozen=True)
class Instrument:
    symbol: str
    name: str
    session_key: SessionKey = "CN"
    kind: Kind = "index"


SHANGHAI_INDEX = "sh000001"
HSTECH = Instrument("HZ5017", "恒生科技", "HK")
NIKKEI = Instrument("N225", "日经 225", "JP")
KOSPI = Instrument("KS11", "韩国 KOSPI", "KR")
TAIWAN = Instrument("TWII", "台湾加权", "TW")
INDEXES = {
    item.symbol: item
    for item in (
        Instrument(SHANGHAI_INDEX, "上证指数"),
        Instrument("sz399001", "深证成指"),
        Instrument("sz399006", "创业板指"),
        Instrument("sh000688", "科创50"),
        HSTECH,
        NIKKEI,
        KOSPI,
        TAIWAN,
    )
}
DOMESTIC_INDEXES = tuple(i.symbol for i in INDEXES.values() if i.session_key == "CN")
APAC_SYMBOLS = tuple(i.symbol for i in INDEXES.values() if i.session_key != "CN")

MAINLAND_MARKETS = {0: "深", 1: "沪"}
MARKET_PREFIXES = {0: "sz", 1: "sh"}
STOCK_SYMBOL = r"(?:sh(?:60|68)[0-9]{4}|sz(?:00|30)[0-9]{4})"
ETF_SYMBOL = r"sh5[123568][0-9]{4}|sz15[89][0-9]{3}"
QUOTE_SYMBOL = rf"(?:{STOCK_SYMBOL}|{ETF_SYMBOL})"


def index_series(read: IndexRead, day: date) -> IndexPriceSeries | OverseasPriceSeries:
    """按指数所属市场生成分时。境外交易日可能与内地不同。"""
    quote = read.quote
    series = (
        IndexPriceSeries if quote.symbol in DOMESTIC_INDEXES else OverseasPriceSeries
    )
    return series(
        symbol=quote.symbol,
        trade_date=day,
        points=read.points,
        previous_close=quote.previous_close,
    )


def security(symbol: str, name: str) -> Instrument:
    """从带交易所前缀的沪深股票或 ETF 代码构造标的。指数请查 INDEXES。"""
    if fullmatch(STOCK_SYMBOL, symbol):
        kind = "stock"
    elif fullmatch(ETF_SYMBOL, symbol):
        kind = "etf"
    else:
        raise ValueError(f"Unknown security {symbol}")
    return Instrument(symbol, name, kind=kind)


def price_decimals(kind: Kind) -> int:
    """返回行情价格和涨跌幅的保留位数，ETF 三位，其余两位。"""
    return 3 if kind == "etf" else 2


def price_change(price: float, previous: float, kind: Kind) -> tuple[float, float]:
    """按标的精度先舍入涨跌额，再据此计算百分数。昨收须非零。"""
    decimals = price_decimals(kind)
    change = round(price - previous, decimals)
    return change, round(change * 100 / previous, decimals)


def make_quote[T: Quote](
    quote_type: type[T],
    instrument: Instrument,
    *,
    last: float | None = None,
    previous: float | None = None,
    **kwargs,
) -> T:
    """组装报价并计算涨跌。非正或非有限价格按缺失处理，保留其他可用字段。"""

    def valid(field: str, value: float | None) -> float | None:
        if value is not None and (not isfinite(value) or value <= 0):
            log.warning("Invalid quote for %s: %s=%s", instrument.symbol, field, value)
            return None
        return value

    last = valid("price", last)
    previous = valid("previous_close", previous)
    change, pct = (
        price_change(last, previous, instrument.kind)
        if last is not None and previous is not None
        else (None, None)
    )
    if issubclass(quote_type, SecurityQuote):
        kwargs["kind"] = instrument.kind
    return quote_type(
        symbol=instrument.symbol,
        name=instrument.name,
        price=last,
        previous_close=previous,
        change=change,
        change_pct=pct,
        **kwargs,
    )
