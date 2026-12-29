"""Emit the serialized dashboard contract for the browser."""

import json

from pydantic import TypeAdapter

from ashboard.models import (
    AnalysisInput,
    AnalysisReportEntry,
    AnalysisTask,
    AnalystList,
    AnomalyPage,
    BreadthDistribution,
    Candle,
    EtfFrame,
    LimitWave,
    MarketMeta,
    MarketPatch,
    MarketState,
    PriceDay,
    SecurityRef,
    Series,
    VolumeCandle,
)

type Dashboard = (
    AnalystList
    | AnalysisInput
    | AnalysisReportEntry
    | AnalysisTask
    | AnomalyPage
    | LimitWave
    | MarketMeta
    | MarketState
    | MarketPatch
    | PriceDay
    | SecurityRef
    | Series
    | Candle
    | EtfFrame
    | VolumeCandle
    | BreadthDistribution
)


if __name__ == "__main__":
    schema = TypeAdapter(Dashboard).json_schema(mode="serialization")
    print(json.dumps(schema, ensure_ascii=False))
