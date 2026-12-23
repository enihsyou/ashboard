from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import MISSING, BaseModel, ConfigDict, Field, PlainSerializer, PrivateAttr

# Preserve the plain string wire schema while working with dates in memory.
TradeDate = Annotated[
    date, PlainSerializer(date.isoformat, return_type=str, when_used="json")
]

MARKET_SCOPE = "沪深"

Availability = Literal["loading", "live", "partial", "unavailable", "delayed", "closed"]
LoadState = Literal["loading", "failed", "ready"]
Direction = Literal["up", "down", "neutral"]
MarketPhase = Literal["preopen", "open", "break", "closed", "unknown"]


class ResponseModel(BaseModel):
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)


class Candle(ResponseModel):
    date: date
    open: float
    high: float
    low: float
    close: float


class StockCandle(Candle):
    volume_lots: float
    amount: float


class EtfMinute(ResponseModel):
    index: int
    price: float
    volume_lots: float
    amount: float


class Intraday(ResponseModel):
    cursor: str | None = None
    replace_from: int | None = None


class EtfDay(Intraday):
    points: list[EtfMinute]
    means: list[float]


class Feed(ResponseModel):
    status: Availability = "loading"
    scope: str | None = None
    as_of: datetime | None = None


class PricePoint(ResponseModel):
    time: str
    price: float
    high: float | None = Field(
        default_factory=lambda: None, exclude_if=lambda value: value is None
    )
    low: float | None = Field(
        default_factory=lambda: None, exclude_if=lambda value: value is None
    )
    opening_price: float | None = Field(
        default_factory=lambda: None, exclude_if=lambda value: value is None
    )
    leading_value: float | None = None
    momentum: float | None = None
    amount: float | None = None


class Quote(ResponseModel):
    symbol: str
    name: str
    market: str
    currency: str
    price: float | None = None
    previous_close: float | None = None
    change: float | None = None
    change_pct: float | None = None
    feed: Feed = Feed()
    points: list[PricePoint] = []
    chart_state: LoadState = "loading"
    chart_feed: Feed | None = None
    sessions: list[tuple[int, int]] = []


class BreadthPoint(ResponseModel):
    time: str
    up: int
    down: int
    limit_up: int | None = None
    limit_down: int | None = None


class PriceIntraday(Intraday):
    kind: Literal["price"] = "price"
    symbol: str
    trade_date: date
    previous_close: float | None = None
    points: list[PricePoint]


class BreadthIntraday(Intraday):
    kind: Literal["breadth"] = "breadth"
    symbol: Literal["breadth"] = "breadth"
    trade_date: date
    points: list[BreadthPoint]


class BreadthBin(ResponseModel):
    label: str
    range: str
    count: int
    direction: Direction


class BreadthCounts(ResponseModel):
    feed: Feed = Feed()
    up: int | None = None
    down: int | None = None
    flat: int | None = None
    limit_up: int | None = None
    limit_down: int | None = None


class BreadthDistributionStats(ResponseModel):
    mean_pct: float
    median_pct: float


class BreadthDistribution(ResponseModel):
    feed: Feed = Feed()
    bins: list[BreadthBin] = []
    stats: BreadthDistributionStats | None = None


class Breadth(BreadthCounts):
    points: list[BreadthPoint] = []
    points_state: LoadState = "loading"


class TurnoverPoint(ResponseModel):
    time: str
    total: float
    minute: float
    minute_change: float | None = None


class TurnoverIntraday(Intraday):
    kind: Literal["turnover"] = "turnover"
    symbol: Literal["turnover"] = "turnover"
    trade_date: date
    points: list[TurnoverPoint]


class Turnover(ResponseModel):
    feed: Feed = Feed()
    points: list[TurnoverPoint] = []


class IndexFunding(ResponseModel):
    main_net: float | None = None
    main_buy_net: float | None = None


class FlowValues(ResponseModel):
    main_net: float
    super_large_net: float | None = None
    large_net: float | None = None
    medium_net: float | None = None
    small_net: float | None = None


class FlowPoint(FlowValues):
    time: str


class Funding(ResponseModel):
    feed: Feed = Feed()
    source: str | None = None
    current: FlowValues | None = None
    points: list[FlowPoint] = []


class StockQuote(Quote):
    amount: float | None = None
    turnover_pct: float | None = None


class Rank(ResponseModel):
    symbol: str
    name: str
    speed_pct: float


class Rankings(ResponseModel):
    feed: Feed = Feed()
    rising: list[Rank] = []
    falling: list[Rank] = []
    rising_state: LoadState = "loading"
    falling_state: LoadState = "loading"


class Anomaly(ResponseModel):
    id: str
    symbol: str
    name: str
    time: str
    kind: Literal["stock", "board"]
    direction: Direction
    label: str
    value: str | None = None


class Anomalies(ResponseModel):
    feed: Feed = Feed()
    trade_date: TradeDate | None = None
    items: list[Anomaly] = []
    alert_overflow: list[Anomaly] = Field(
        default_factory=list, exclude_if=lambda rows: not rows
    )
    history_cursor: str | None = None


class AnomalyPage(Anomalies):
    stock_quotes: dict[str, StockQuote] = {}


class MarketSnapshot(ResponseModel):
    source: str
    generated_at: datetime
    trade_date: TradeDate | None = None
    previous_trade_date: TradeDate | None = None
    phase: MarketPhase = "unknown"
    indexes: list[Quote] = []
    apac: list[Quote] = []
    breadth: Breadth = Breadth()
    turnover: Turnover = Turnover()
    funding: Funding = Funding()
    index_funding: dict[str, IndexFunding] | None = None
    stock_quotes: dict[str, StockQuote] = {}
    rankings: Rankings = Rankings()
    anomalies: Anomalies = Anomalies()


class MarketUpdate(BaseModel):
    _read_failed: bool = PrivateAttr(default=False)

    # Omitted sections stay unchanged. Nullable fields can be explicitly cleared.
    generated_at: datetime | MISSING = MISSING
    trade_date: TradeDate | MISSING = MISSING
    previous_trade_date: TradeDate | None | MISSING = MISSING
    phase: MarketPhase | MISSING = MISSING
    index_quotes: list[Quote] = Field(default_factory=list)
    index_charts: list[Quote] = Field(default_factory=list)
    hong_kong: Quote | MISSING = MISSING
    apac: list[Quote] | MISSING = MISSING
    breadth_counts: BreadthCounts | MISSING = MISSING
    breadth_points: list[BreadthPoint] | MISSING = MISSING
    breadth_points_state: LoadState | MISSING = MISSING
    turnover: Turnover | MISSING = MISSING
    funding: Funding | MISSING = MISSING
    index_funding: dict[str, IndexFunding] | None | MISSING = MISSING
    stock_quotes: dict[str, StockQuote] = Field(default_factory=dict)
    rankings: Rankings | MISSING = MISSING
    anomalies: Anomalies | MISSING = MISSING
