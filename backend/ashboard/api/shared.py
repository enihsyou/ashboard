"""One market service shared by the stream and all on-demand routes."""

import logging
from collections.abc import Generator
from contextlib import contextmanager
from datetime import date

from eltdx.exceptions import EltdxError
from fastapi import HTTPException

from ashboard.cache import CACHE_DIR
from ashboard.history import HISTORY_DIR
from ashboard.instruments import DOMESTIC_INDEXES, HK_INDEX
from ashboard.service import MarketService
from ashboard.sources.clients import market_pools
from ashboard.sources.eltdx import EltdxSource

source = EltdxSource(cache_dir=CACHE_DIR, pools=market_pools)
market = MarketService(
    source,
    "eltdx",
    (*DOMESTIC_INDEXES, HK_INDEX.symbol),
    cache_dir=CACHE_DIR,
    history_dir=HISTORY_DIR,
    preconnect=source.preconnect,
    read_limits=source.queries.read_limits,
)


def require_session(trade_date: date) -> None:
    if market.snapshot.trade_date != trade_date:
        raise HTTPException(status_code=404)


def available[T](value: T | None) -> T:
    if value is None:
        raise HTTPException(status_code=503)
    return value


@contextmanager
def upstream() -> Generator[None, None, None]:
    try:
        yield
    except (EltdxError, OSError, ValueError) as error:
        logging.getLogger(__name__).warning(
            "eltdx upstream error: %s", error, exc_info=True
        )
        raise HTTPException(status_code=503) from error
