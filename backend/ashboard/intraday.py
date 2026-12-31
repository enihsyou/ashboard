"""One cursor protocol for every kind of intraday series."""

from datetime import date
from hashlib import blake2s
from secrets import token_bytes

from pydantic_core import to_json

from ashboard.constants import CURSOR_DIGEST_BYTES, CURSOR_KEY_BYTES
from ashboard.instruments import INDEXES
from ashboard.metrics import index_revisions, series_work
from ashboard.models import (
    BreadthPoint,
    BreadthSeries,
    EtfSeries,
    IndexPriceSeries,
    Series,
)

MARKET_SERIES = INDEXES.keys() | {"breadth", "funding", "turnover"}
_cursor_key = token_bytes(CURSOR_KEY_BYTES)


class SeriesStore:
    def __init__(self) -> None:
        self.rows: dict[str, Series] = {}

    def put(self, chart: Series) -> bool:
        """按标的整条替换分时序列，返回内容是否变化。"""
        previous = self.rows.get(chart.symbol)
        if chart == previous:
            return False
        if isinstance(previous, IndexPriceSeries) and isinstance(
            chart, IndexPriceSeries
        ):
            index_revisions(previous, chart)
        self.rows[chart.symbol] = chart
        return True

    @property
    def breadth(self) -> list[BreadthPoint]:
        series = self.rows.get("breadth")
        return series.points if isinstance(series, BreadthSeries) else []

    def delta(self, symbol: str, day: date, cursor: str | None = None) -> Series | None:
        """仅对指定交易日的缓存生成增量，日期不符或未缓存时返回 None。"""
        chart = self.rows.get(symbol)
        if chart is None or chart.trade_date != day:
            return None
        return series_delta(chart, cursor)


def series_delta[T: Series](chart: T, cursor: str | None) -> T:
    """校验客户端保留的前缀并重发可变的末点。游标缺失或失效时返回全量。"""
    if not chart.points and not isinstance(chart, EtfSeries):
        return chart
    identity = (
        chart.kind,
        chart.symbol,
        chart.trade_date,
        chart.means if isinstance(chart, EtfSeries) else None,
    )

    # The last minute can still change. Only fingerprint points the client keeps.
    def fingerprint(count: int) -> str:
        # 若前缀计算占比高，可按曲线版本复用历史指纹，修订时从首个变化点失效。
        with series_work("fingerprint", chart.kind, count):
            prefix = to_json((identity, chart.points[:count]))
            digest = blake2s(
                prefix, key=_cursor_key, digest_size=CURSOR_DIGEST_BYTES
            ).hexdigest()
            return f"{count}.{digest}"

    last = max(0, len(chart.points) - 1)
    token = fingerprint(last)
    # ETF snapshots are shared between clients. Never modify the cached model.
    update: dict[str, object] = {"cursor": token}
    if cursor:
        size = cursor.partition(".")[0]
        if len(size) <= len(str(last)) and size.isdecimal():
            count = int(size)
            if cursor == token or (count < last and cursor == fingerprint(count)):
                update.update(replace_from=count, points=chart.points[count:])
                if isinstance(chart, EtfSeries):
                    update["means"] = []
    return chart.model_copy(update=update)
