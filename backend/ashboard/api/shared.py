"""One market service shared by the stream and all on-demand routes."""

from collections.abc import Generator
from contextlib import contextmanager
from datetime import date

from eltdx.exceptions import EltdxError
from fastapi import HTTPException

from ashboard.cache import CACHE_DIR
from ashboard.history import HISTORY_DIR
from ashboard.service import MarketService
from ashboard.sources.clients import market_pools
from ashboard.sources.eltdx import EltdxSource
from ashboard.sources.quotes import DOMESTIC_INDEXES, HK_INDEX

source = EltdxSource(cache_dir=CACHE_DIR, pools=market_pools)
market = MarketService(
    source,
    "eltdx",
    (*[item[0] for item in DOMESTIC_INDEXES], HK_INDEX[1]),
    cache_dir=CACHE_DIR,
    history_dir=HISTORY_DIR,
    preconnect=source.preconnect,
    read_limits=source.read_limits,
)


def require_session(trade_date: date) -> None:
    if market.snapshot.trade_date != trade_date.isoformat():
        raise HTTPException(status_code=404)


def available[T](value: T | None) -> T:
    if value is None:
        raise HTTPException(status_code=503)
    return value


@contextmanager
def upstream() -> Generator[None, None, None]:
    try:
        yield
    except (EltdxError, OSError) as error:
        raise HTTPException(status_code=503) from error
