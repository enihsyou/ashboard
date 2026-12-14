from datetime import date, datetime
from typing import Literal

from pydantic import MISSING, BaseModel, ConfigDict, Field, PrivateAttr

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


class EtfDay(ResponseModel):
    points: list[EtfMinute]
    means: list[float]


class Feed(ResponseModel):
    status: Availability = "loading"
    scope: str | None = None
    as_of: datetime | None = None


class PricePoint(ResponseModel):
    time: str
    price: float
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


class Intraday(ResponseModel):
    cursor: str | None = None
    replace_from: int | None = None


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


class BreadthDistributionStats(ResponseModel):
    mean_pct: float
    median_pct: float


class BreadthDistribution(ResponseModel):
    feed: Feed = Feed()
    bins: list[BreadthBin] = []
    stats: BreadthDistributionStats | None = None


class Breadth(BreadthCounts):
    distribution_feed: Feed = Feed()
    points: list[BreadthPoint] = []
    points_state: LoadState = "loading"
    bins: list[BreadthBin] = []
    stats: BreadthDistributionStats | None = None


class TurnoverPoint(ResponseModel):
    time: str
    today: float | None = None
    previous: float | None = None
    minute: float | None = None
    minute_change: float | None = None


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
    actual_turnover_pct: float | None = None


class RankedQuote(StockQuote):
    speed_pct: float


class Rankings(ResponseModel):
    feed: Feed = Feed()
    rising: list[RankedQuote] = []
    falling: list[RankedQuote] = []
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
    quote: StockQuote | None = None


class Anomalies(ResponseModel):
    feed: Feed = Feed()
    trade_date: str | None = None
    items: list[Anomaly] = []
    alert_overflow: list[Anomaly] = Field(
        default_factory=list, exclude_if=lambda rows: not rows
    )
    history_cursor: str | None = None


class MarketSnapshot(ResponseModel):
    source: str
    generated_at: datetime
    trade_date: str | None = None
    phase: MarketPhase = "unknown"
    indexes: list[Quote] = []
    apac: list[Quote] = []
    breadth: Breadth = Breadth()
    turnover: Turnover = Turnover()
    funding: Funding = Funding()
    index_funding: dict[str, IndexFunding] | None = None
    rankings: Rankings = Rankings()
    anomalies: Anomalies = Anomalies()


class MarketUpdate(BaseModel):
    _read_failed: bool = PrivateAttr(default=False)

    # Omitted sections stay unchanged. Only index funding can be cleared.
    generated_at: datetime | MISSING = MISSING
    trade_date: str | MISSING = MISSING
    phase: MarketPhase | MISSING = MISSING
    index_quotes: list[Quote] = Field(default_factory=list)
    index_charts: list[Quote] = Field(default_factory=list)
    hong_kong: Quote | MISSING = MISSING
    apac: list[Quote] | MISSING = MISSING
    breadth_counts: BreadthCounts | MISSING = MISSING
    breadth_points: list[BreadthPoint] | MISSING = MISSING
    breadth_points_state: LoadState | MISSING = MISSING
    breadth_distribution: BreadthDistribution | MISSING = MISSING
    turnover: Turnover | MISSING = MISSING
    funding: Funding | MISSING = MISSING
    index_funding: dict[str, IndexFunding] | None | MISSING = MISSING
    rankings: Rankings | MISSING = MISSING
    anomalies: Anomalies | MISSING = MISSING
