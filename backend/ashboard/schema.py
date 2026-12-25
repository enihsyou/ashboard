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


def openapi_schema() -> dict:
    adapters = (
        TypeAdapter(AnomalyPage),
        TypeAdapter(MarketMeta),
        TypeAdapter(MarketState),
        TypeAdapter(MarketPatch),
        TypeAdapter(SecurityRef),
        TypeAdapter(Series),
        TypeAdapter(Candle),
        TypeAdapter(EtfActivity),
        TypeAdapter(StockCandle),
        TypeAdapter(BreadthDistribution),
    )
    _, schema = TypeAdapter.json_schemas(
        ((i, "serialization", adapter) for i, adapter in enumerate(adapters)),
        ref_template="#/components/schemas/{model}",
    )
    return {
        "openapi": "3.1.0",
        "info": {"title": "A 股行情看板", "version": "1.0.0"},
        "paths": {},
        "components": {"schemas": schema["$defs"]},
    }


if __name__ == "__main__":
    print(json.dumps(openapi_schema(), ensure_ascii=False))
