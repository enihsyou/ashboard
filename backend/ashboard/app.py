import asyncio
import logging
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager, suppress
from datetime import datetime
from functools import partial
from importlib.metadata import version

from fastapi import FastAPI

from ashboard import assets, metrics
from ashboard.api import analysis, charts, events, securities, speech, transfer
from ashboard.api.shared import market, source
from ashboard.cache_utils import resident_entries
from ashboard.calendar import SHANGHAI, market_schedule
from ashboard.closing import run_closing
from ashboard.constants import MAC_POOL_LIMIT, TDX_POOL_SIZE
from ashboard.sources.eastmoney import cached_flow_days
from ashboard.sources.etf import cached_points

POOL_SAMPLE_INTERVAL = 0.1  # Sample local occupancy between Prometheus scrapes.


async def _sample_pools() -> None:
    """只采样共享行情池的本地状态，不创建连接或触发行情读取。"""
    while True:
        metrics.sample_pool("tdx", TDX_POOL_SIZE, source.pools.tdx.occupancy())
        metrics.sample_pool("mac", MAC_POOL_LIMIT, source.pools.mac.occupancy())
        await asyncio.sleep(POOL_SAMPLE_INTERVAL)


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncGenerator[None]:
    log = logging.getLogger("uvicorn.error")
    now = datetime.now(SHANGHAI)
    active, _ = market_schedule("index quotes", now)
    log.info(
        "ashboard %s | 行情 %s %s | %s %s | A 股 %s",
        application.version,
        market.snapshot.source,
        version("eltdx"),
        now.strftime("%Y-%m-%d %H:%M:%S"),
        SHANGHAI,
        "交易中" if active else "休市",
    )
    warmup = asyncio.create_task(market.warmup())
    closing = asyncio.create_task(run_closing(market))
    sampler = asyncio.create_task(_sample_pools()) if metrics.enabled else None
    try:
        yield
    finally:
        if sampler is not None:
            sampler.cancel()
            with suppress(asyncio.CancelledError):
                await sampler
        closing.cancel()
        with suppress(asyncio.CancelledError):
            await closing
        warmup.cancel()
        with suppress(asyncio.CancelledError):
            await warmup
        await market.close()
        await asyncio.to_thread(source.close)


def create_app() -> FastAPI:
    """组装看板应用，多个应用实例共用进程内的行情服务和数据源。"""
    app = FastAPI(title="A 股行情看板", version=version("ashboard"), lifespan=lifespan)
    api_routers = (
        analysis.router,
        speech.router,
        charts.router,
        securities.router,
        transfer.router,
        events.router,
    )
    for router in api_routers:
        app.include_router(router)
    if metrics.enabled:
        _observe_caches()
        metrics.install(app, api_routers)
    app.include_router(assets.router)
    return app


def _observe_caches() -> None:
    pool = source.queries.series
    metrics.observe_cache(
        "stock_minutes",
        pool.minute_entries,
        pool.minute_points,
        payload_bytes=pool.minute_bytes,
    )
    metrics.observe_cache("stock_candles", pool.candle_entries, pool.candle_points)
    metrics.observe_cache(
        "speech",
        lambda: len(speech.cache),
        payload_bytes=lambda: sum(map(len, speech.cache.values())),
    )
    metrics.observe_cache(
        "stock_catalog", lambda: int(securities.stock_list is not None)
    )
    metrics.observe_cache(
        "breadth_distribution", lambda: int(charts.distribution_cache is not None)
    )
    metrics.observe_cache("daily_flow", cached_flow_days)
    metrics.observe_cache(
        "market",
        lambda: len(market.series.rows),
        lambda: sum(len(line.points) for line in market.series.rows.values()),
    )
    metrics.observe_cache(
        "etf_series", partial(resident_entries, "etf_series"), cached_points
    )
    for name in (
        "price_profile",
        "review",
        "etf_activity",
        "etf_roster",
        "etf_catalog",
        "etf_broad",
    ):
        metrics.observe_cache(name, partial(resident_entries, name))


app = create_app()
