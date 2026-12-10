"""Emit the serialized dashboard contract for the browser."""

import json

from ashboard.models import MarketSnapshot


def openapi_schema() -> dict:
    schema = MarketSnapshot.model_json_schema(
        mode="serialization", ref_template="#/components/schemas/{model}"
    )
    schemas = schema.pop("$defs")
    schemas["MarketSnapshot"] = schema

    # Direction and availability are also used independently in the browser.
    aliases = {
        "Availability": schemas["Feed"]["properties"]["status"],
        "Direction": schemas["Anomaly"]["properties"]["direction"],
    }
    return {
        "openapi": "3.1.0",
        "info": {"title": "A股行情看板", "version": "1.0.0"},
        "paths": {},
        "components": {"schemas": schemas | aliases},
    }


if __name__ == "__main__":
    print(json.dumps(openapi_schema(), ensure_ascii=False))
