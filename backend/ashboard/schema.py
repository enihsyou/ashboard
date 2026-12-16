"""Emit the serialized dashboard contract for the browser."""

import json

from ashboard.models import (
    AnomalyPage,
    BreadthDistribution,
    BreadthIntraday,
    Candle,
    EtfDay,
    MarketSnapshot,
    MarketUpdate,
    PriceIntraday,
    StockCandle,
    TurnoverIntraday,
)


def openapi_schema() -> dict:
    schemas = {}
    for model in (
        AnomalyPage,
        MarketSnapshot,
        MarketUpdate,
        Candle,
        EtfDay,
        StockCandle,
        TurnoverIntraday,
        PriceIntraday,
        BreadthDistribution,
        BreadthIntraday,
    ):
        schema = model.model_json_schema(
            mode="serialization", ref_template="#/components/schemas/{model}"
        )
        schemas.update(schema.pop("$defs", {}))
        schemas[model.__name__] = schema

    # The service timestamps every SSE update after collection.
    schemas["MarketUpdate"]["required"] = ["generated_at"]

    # Direction and availability are also used independently in the browser.
    aliases = {
        "Availability": schemas["Feed"]["properties"]["status"],
        "Direction": schemas["Anomaly"]["properties"]["direction"],
        "LoadState": schemas["Quote"]["properties"]["chart_state"],
    }
    return {
        "openapi": "3.1.0",
        "info": {"title": "A 股行情看板", "version": "1.0.0"},
        "paths": {},
        "components": {"schemas": schemas | aliases},
    }


if __name__ == "__main__":
    print(json.dumps(openapi_schema(), ensure_ascii=False))
