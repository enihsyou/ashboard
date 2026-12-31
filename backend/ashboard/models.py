from dataclasses import dataclass, field
from datetime import date, datetime
from operator import is_none
from typing import Literal, Self, TypedDict

from pydantic import BaseModel, ConfigDict, Field, model_validator

type Availability = Literal[
    "loading", "live", "partial", "unavailable", "delayed", "closed"
]
type LoadState = Literal["loading", "failed", "ready"]
type Direction = Literal["up", "down", "neutral"]
MarketPhase = Literal["preopen", "open", "break", "closed", "unknown"]


class ResponseModel(BaseModel):
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)


# 省略缺值，并让序列化 Schema 将这些属性标为可选。
OMIT_NONE = Field(default=None, exclude_if=is_none)


class Ohlc(ResponseModel):
    open: float
    high: float
    low: float
    close: float


class VolumeMetrics(ResponseModel):
    volume_lots: float
    amount: float


class Candle(Ohlc):
    date: date


class VolumeCandle(Candle, VolumeMetrics):
    pass


class PriceDay(ResponseModel):
    date: date
    close: float | None
    state: Literal["ready", "inactive", "no_bar", "missing", "mismatch"]
    # Price in cents → five-minute slot → lots per aggregate print.
    cells: dict[int, dict[int, list[int]]] = Field(default_factory=dict)


class EtfMinute(VolumeMetrics):
    index: int
    price: float
    high: float
    low: float


class Feed(ResponseModel):
    state: Availability = "loading"
    as_of: datetime | None = None


_CLOCK_MINUTE = r"(?:[01][0-9]|2[0-3]):[0-5][0-9]"


class TimedPoint(ResponseModel):
    time: str = Field(
        pattern=rf"^{_CLOCK_MINUTE}$",
        description="北京时间 HH:mm，分时点的分钟合并键。",
    )


class PricePoint(TimedPoint):
    price: float
    amount: float | None = OMIT_NONE


class MinutePricePoint(PricePoint):
    high: float
    low: float


class IndexPricePoint(MinutePricePoint):
    leading_value: float | None = OMIT_NONE
    momentum: float | None = OMIT_NONE


class Quote(ResponseModel):
    symbol: str
    name: str
    price: float | None = None
    previous_close: float | None = None
    change: float | None = None
    change_pct: float | None = None
    feed: Feed = Feed()


class SecurityRef(ResponseModel):
    symbol: str
    name: str
    kind: Literal["stock", "etf"]


class IndexMeta(ResponseModel):
    symbol: str
    name: str
    session_key: Literal["CN", "HK", "JP", "KR", "TW"]


class SessionChange(ResponseModel):
    day: date
    sessions: list[tuple[int, int]]
    holiday: str | None


class MarketMeta(ResponseModel):
    changes: dict[str, SessionChange]
    sessions: dict[str, list[tuple[int, int]]]
    auction: tuple[int, int]
    closing_auction: int
    review_days: int
    quote_delay_ms: int
    indexes: list[IndexMeta]


class ChartMeta(ResponseModel):
    state: LoadState
    feed: Feed
    rev: int
    trade_date: date | None


class UpDownCount(ResponseModel):
    up: int
    down: int


class BreadthPoint(TimedPoint):
    movers: UpDownCount
    limits: UpDownCount | None = OMIT_NONE


class BreadthBin(ResponseModel):
    label: str
    range: str
    count: int
    direction: Direction


class BreadthCounts(ResponseModel):
    feed: Feed = Feed()
    movers: UpDownCount | None = OMIT_NONE
    flat: int | None = OMIT_NONE
    limits: UpDownCount | None = OMIT_NONE


class BreadthDistributionStats(ResponseModel):
    mean_pct: float
    median_pct: float


class BreadthDistribution(ResponseModel):
    feed: Feed = Feed()
    bins: list[BreadthBin] = []
    stats: BreadthDistributionStats | None = None


class TurnoverPoint(TimedPoint):
    total: float
    minute: float
    minute_change: float | None = None


class Turnover(ResponseModel):
    feed: Feed = Feed()
    points: list[TurnoverPoint] = []


class IndexFunding(ResponseModel):
    main_net: float | None = None
    main_buy_net: float | None = None


class FlowValues(ResponseModel):
    main_net: float
    super_large_net: float
    large_net: float
    medium_net: float
    small_net: float


class IndexOrders(ResponseModel):
    amount: float
    inflow: float
    outflow: float
    sampled_at: int  # Seconds since midnight in Shanghai.


class FlowPoint(TimedPoint):
    market: FlowValues
    hs300_net: float | None = OMIT_NONE
    index_orders: dict[str, IndexOrders] | None = OMIT_NONE


class FundingState(ResponseModel):
    feed: Feed = Feed()
    current: FlowValues | None = None


@dataclass(kw_only=True)
class Funding:
    state: FundingState = field(default_factory=FundingState)
    points: list[FlowPoint] = field(default_factory=list)


class SecurityQuote(Quote):
    kind: Literal["stock", "etf"]
    amount: float | None = OMIT_NONE
    turnover_pct: float | None = OMIT_NONE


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
    time: str = Field(
        pattern=rf"^{_CLOCK_MINUTE}:[0-5][0-9](?:\.[0-9]{{1,6}})?$",
        description="北京时间 HH:mm:ss，可带 1 至 6 位小数秒。",
    )
    kind: Literal["stock", "board"]
    direction: Direction
    label: str
    value: str | None = None


class LimitWave(ResponseModel):
    label: Literal["炸板潮", "翘板潮"]
    at: datetime
    count: int


class Anomalies(ResponseModel):
    feed: Feed = Feed()
    trade_date: date | None = None
    items: list[Anomaly] = []
    history_cursor: str | None = None


class AnomalyPage(ResponseModel):
    anomalies: Anomalies
    stock_quotes: dict[str, SecurityQuote] = {}


class MarketState(ResponseModel):
    source: str
    generated_at: datetime
    trade_date: date | None = None
    previous_trade_date: date | None = None
    phase: MarketPhase = "unknown"
    quotes: dict[str, Quote] = {}
    charts: dict[str, ChartMeta] = {}
    stocks: dict[str, SecurityQuote] = {}
    index_funding: dict[str, IndexFunding] = {}
    breadth: BreadthCounts = BreadthCounts()
    funding: FundingState = FundingState()
    rankings: Rankings = Rankings()
    anomalies: Anomalies = Anomalies()


class MarketPatch(TypedDict, total=False):
    generated_at: datetime
    previous_trade_date: date | None
    phase: MarketPhase
    quotes: dict[str, Quote]
    charts: dict[str, ChartMeta]
    stocks: dict[str, SecurityQuote | None]
    index_funding: dict[str, IndexFunding | None]
    breadth: BreadthCounts
    funding: FundingState
    rankings: Rankings
    anomalies: Anomalies


class SeriesDelta[T](ResponseModel):
    symbol: str
    trade_date: date
    cursor: str | None = None
    replace_from: int | None = None
    points: list[T]


class OverseasPriceSeries(SeriesDelta[PricePoint]):
    kind: Literal["overseas"] = "overseas"
    previous_close: float | None = None


class IndexPriceSeries(SeriesDelta[IndexPricePoint]):
    kind: Literal["index"] = "index"
    previous_close: float | None = None


class PriceSeries(SeriesDelta[MinutePricePoint]):
    kind: Literal["price"] = "price"
    previous_close: float | None = None


class BreadthSeries(SeriesDelta[BreadthPoint]):
    kind: Literal["breadth"] = "breadth"
    symbol: str = "breadth"


class TurnoverSeries(SeriesDelta[TurnoverPoint]):
    kind: Literal["turnover"] = "turnover"
    symbol: str = "turnover"


class FundingSeries(SeriesDelta[FlowPoint]):
    kind: Literal["funding"] = "funding"
    symbol: str = "funding"


class EtfSeries(SeriesDelta[EtfMinute]):
    kind: Literal["etf"] = "etf"
    opening: MinutePricePoint | None = OMIT_NONE
    means: list[float]
    floor: float | None = None


class EtfHit(ResponseModel):
    index: int
    minutes: int
    amount: float
    minimum: float
    ratio: float | None


class EtfProduct(ResponseModel):
    name: str
    benchmark: str | None = None


class EtfSurge(ResponseModel):
    index: int
    end: int
    starts: dict[str, int]
    benchmarks: list[str]


class EtfActivity(ResponseModel):
    target: SecurityRef
    latest: int
    hits: list[EtfHit]


class EtfFrame(ResponseModel):
    rows: list[EtfActivity]
    surges: list[EtfSurge]


type Series = (
    OverseasPriceSeries
    | IndexPriceSeries
    | PriceSeries
    | BreadthSeries
    | TurnoverSeries
    | FundingSeries
    | EtfSeries
)


@dataclass(kw_only=True)
class IndexRead[T: PricePoint]:
    quote: Quote
    chart_state: LoadState
    points: list[T] = field(default_factory=list)
    chart_feed: Feed | None = None


@dataclass(kw_only=True)
class Observation:
    """One collector read. Series and transient alerts never enter MarketState."""

    trade_date: date | None = None
    previous_trade_date: date | None = None
    phase: MarketPhase | None = None
    quotes: list[Quote] = field(default_factory=list)
    charts: list[IndexRead] = field(default_factory=list)
    breadth: BreadthCounts | None = None
    breadth_points: list[BreadthPoint] | None = None
    breadth_state: LoadState | None = None
    turnover: Turnover | None = None
    funding: Funding | None = None
    index_funding: dict[str, IndexFunding] | None = None
    stocks: dict[str, SecurityQuote] = field(default_factory=dict)
    rankings: Rankings | None = None
    anomalies: Anomalies | None = None
    alerts: list[Anomaly] = field(default_factory=list)
    waves: list[LimitWave] = field(default_factory=list)
    failed: bool = False


class Analyst(ResponseModel):
    id: str
    name: str


class AnalystList(ResponseModel):
    enabled: bool
    analysts: list[Analyst]


class AnalysisDay(Candle):
    vol: int
    prices: dict[int, int]


class AnalysisRequest(ResponseModel):
    model_config = ConfigDict(extra="forbid")
    symbol: str
    analyst_id: str
    as_of: date
    horizon: Literal[1, 5, 10]


class AnalysisLevel(ResponseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    id: str = Field(min_length=1, max_length=48)
    kind: Literal["支撑", "观察", "压力"]
    low: int = Field(gt=0, strict=True)
    high: int = Field(gt=0, strict=True)
    why: str = Field(min_length=1, max_length=500)

    @model_validator(mode="after")
    def ordered(self) -> Self:
        if self.low > self.high:
            raise ValueError("价带下界不能高于上界")
        return self


class AnalysisReport(ResponseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=100)
    summary: str = Field(min_length=1, max_length=3000)
    levels: list[AnalysisLevel]
    invalid: str = Field(min_length=1, max_length=500)

    @model_validator(mode="after")
    def distinct_levels(self) -> Self:
        if len(self.levels) > 12:
            raise ValueError("最多提交 12 个价带")
        if len({level.id for level in self.levels}) != len(self.levels):
            raise ValueError("价带 ID 重复")
        return self


type AnalysisState = Literal[
    "preparing",
    "sending",
    "waiting",
    "claimed",
    "completed",
    "failed",
    "expired",
    "cancelled",
]


class AnalysisTask(ResponseModel):
    request: AnalysisRequest
    id: str
    analyst: str
    created: datetime
    expires: datetime
    state: AnalysisState
    error: str | None = OMIT_NONE
    report: AnalysisReport | None = OMIT_NONE


class AnalysisReportEntry(ResponseModel):
    request: AnalysisRequest
    id: str
    analyst: str
    created: datetime
    title: str


class PriceEvidence(ResponseModel):
    lots: int
    recent_lots: int
    concentration: float


class AnalysisInput(ResponseModel):
    request: AnalysisRequest
    version: Literal[1] = 1
    task_id: str
    adjustment: Literal["none"] = "none"
    units: Literal["OHLC 元，分价键和报告价带为分，成交量为手"] = (
        "OHLC 元，分价键和报告价带为分，成交量为手"
    )
    days: list[AnalysisDay]
    recent_days: int
    recent_share: float
    evidence: dict[int, PriceEvidence]
