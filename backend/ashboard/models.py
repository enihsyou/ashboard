from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, PrivateAttr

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


class Feed(ResponseModel):
    status: Availability = "loading"
    scope: str | None = None
    as_of: datetime | None = None


class PricePoint(ResponseModel):
    time: str
    price: float
    leading_value: float | None = None
    momentum: float | None = None
    volume: float | None = None
    amount: float | None = None


class Quote(ResponseModel):
    symbol: str
    name: str
    price: float | None = None
    previous_close: float | None = None
    change: float | None = None
    change_pct: float | None = None
    speed_pct: float | None = None
    amount: float | None = None
    actual_turnover_pct: float | None = None
    currency: str | None = None
    market: str | None = None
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
    sentiment: str | None = None


class BreadthDistribution(ResponseModel):
    feed: Feed = Feed()
    bins: list[BreadthBin] = []


class Breadth(BreadthCounts):
    distribution_feed: Feed = Feed()
    points: list[BreadthPoint] = []
    points_state: LoadState = "loading"
    bins: list[BreadthBin] = []


class TurnoverPoint(ResponseModel):
    time: str
    today: float | None = None
    previous: float | None = None
    minute: float | None = None
    minute_change: float | None = None


class Turnover(ResponseModel):
    feed: Feed = Feed()
    forecast: float | None = None
    points: list[TurnoverPoint] = []


class FlowValues(ResponseModel):
    super_large: float | None = None
    large: float | None = None
    medium: float | None = None
    small: float | None = None
    main_net: float | None = None
    main_buy_net: float | None = None


class FlowPoint(FlowValues):
    time: str


class Funding(ResponseModel):
    feed: Feed = Feed()
    source: str | None = None
    current: FlowValues | None = None
    points: list[FlowPoint] = []


class Rankings(ResponseModel):
    feed: Feed = Feed()
    rising: list[Quote] = []
    falling: list[Quote] = []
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
    quote: Quote | None = None


class Anomalies(ResponseModel):
    feed: Feed = Feed()
    trade_date: str | None = None
    items: list[Anomaly] = []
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
    shanghai_funding: FlowValues | None = None
    rankings: Rankings = Rankings()
    anomalies: Anomalies = Anomalies()


class MarketUpdate(BaseModel):
    _read_failed: bool = PrivateAttr(default=False)

    generated_at: datetime | None = None
    trade_date: str | None = None
    phase: MarketPhase | None = None
    index_quotes: list[Quote] | None = None
    index_charts: list[Quote] | None = None
    hong_kong: Quote | None = None
    apac: list[Quote] | None = None
    breadth_counts: BreadthCounts | None = None
    breadth_points: list[BreadthPoint] | None = None
    breadth_points_state: LoadState | None = None
    breadth_distribution: BreadthDistribution | None = None
    turnover: Turnover | None = None
    funding: Funding | None = None
    shanghai_funding: FlowValues | None = None
    rankings: Rankings | None = None
    anomalies: Anomalies | None = None
