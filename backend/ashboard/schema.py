"""Emit the serialized dashboard contract for the browser."""

import json

from pydantic import TypeAdapter

from ashboard.models import (
    AnomalyPage,
    BreadthDistribution,
    Candle,
    EtfActivity,
    MarketMeta,
    MarketPatch,
    MarketState,
    SecurityRef,
    Series,
    StockCandle,
)

type Dashboard = (
    AnomalyPage
    | MarketMeta
    | MarketState
    | MarketPatch
    | SecurityRef
    | Series
    | Candle
    | EtfActivity
    | StockCandle
    | BreadthDistribution
)


if __name__ == "__main__":
    schema = TypeAdapter(Dashboard).json_schema(mode="serialization")
    print(json.dumps(schema, ensure_ascii=False))
