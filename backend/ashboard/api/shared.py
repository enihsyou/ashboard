"""One market service shared by the stream and all on-demand routes."""

import logging
from collections.abc import Generator
from contextlib import contextmanager
from datetime import date

from eltdx.exceptions import EltdxError
from fastapi import HTTPException

from ashboard.api import speech
from ashboard.cache import CACHE_DIR
from ashboard.cache_utils import expire_caches
from ashboard.metrics import idle_cleanup
from ashboard.models import Funding, FundingSeries
from ashboard.service import MarketService
from ashboard.sources.clients import market_pools
from ashboard.sources.eltdx import EltdxSource

source = EltdxSource(pools=market_pools)


def clear_idle_caches() -> None:
    """在事件循环内释放可重建的查询数据，保留行情快照和磁盘缓存。"""
    with idle_cleanup():
        source.queries.series.clear()
        speech.cache.clear()
        expire_caches()


market = MarketService(
    source,
    "eltdx",
    cache_dir=CACHE_DIR,
    preconnect=source.preconnect,
    read_limits=source.queries.read_limits,
    on_idle=clear_idle_caches,
)


def _restore_funding(market: MarketService, source: EltdxSource) -> None:
    # 上游补尾时仍需合并重启前采到的指数大单。
    line = market.series.rows.get("funding")
    if isinstance(line, FundingSeries):
        source.session.last_funding = Funding(
            state=market.snapshot.funding, points=line.points
        )


_restore_funding(market, source)


def require_session(trade_date: date) -> None:
    """限制仅支持当前行情交易日的请求，日期不符时返回 HTTP 404。"""
    if market.snapshot.trade_date != trade_date:
        raise HTTPException(status_code=404)


def available[T](value: T | None) -> T:
    """仅将 None 转为 HTTP 503，保留成功读取的空结果。"""
    if value is None:
        raise HTTPException(status_code=503)
    return value


@contextmanager
def upstream() -> Generator[None]:
    """将上游读取异常转为 HTTP 503。"""
    try:
        yield
    except (EltdxError, OSError, ValueError) as error:
        logging.getLogger(__name__).warning(
            "eltdx upstream error: %s", error, exc_info=True
        )
        raise HTTPException(status_code=503) from error
