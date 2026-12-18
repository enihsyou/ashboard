from ashboard.models import MarketSnapshot, MarketUpdate, Quote


class LatestChanges:
    """Keep one value per section or index symbol, independent of subscriber lag."""

    def __init__(self) -> None:
        self._stocks: dict[str, int] = {}
        self._sections: dict[str, tuple[int, object]] = {}
        self._indexes: dict[str, dict[str, tuple[int, Quote]]] = {
            "index_quotes": {},
            "index_charts": {},
            "apac": {},
        }

    def record(
        self, revision: int, update: MarketUpdate, snapshot: MarketSnapshot
    ) -> None:
        for field in update.model_fields_set:
            value = getattr(update, field)
            if field == "stock_quotes":
                self._stocks = {
                    code: revision
                    if code in update.stock_quotes
                    else self._stocks.get(code, 0)
                    for code in snapshot.stock_quotes
                }
            elif field in self._indexes:
                for quote in value:
                    self._indexes[field][quote.symbol] = revision, quote
            else:
                self._sections[field] = revision, value

    def since(self, revision: int, snapshot: MarketSnapshot) -> MarketUpdate:
        changed = {
            field: value
            for field, (version, value) in self._sections.items()
            if version > revision
        }
        for field, indexes in self._indexes.items():
            quotes = [
                quote for version, quote in indexes.values() if version > revision
            ]
            if quotes:
                changed[field] = quotes
        if "rankings" in changed or "anomalies" in changed:
            changed["stock_quotes"] = {
                code: quote
                for code, quote in snapshot.stock_quotes.items()
                if self._stocks.get(code, 0) > revision
            }
        return MarketUpdate.model_construct(None, **changed)
