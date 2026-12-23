import logging
from collections.abc import Callable, Generator
from contextlib import contextmanager
from math import isfinite
from threading import Condition

from eltdx import ExTdxClient, MacClient, TdxClient
from eltdx.exceptions import EltdxError

from ashboard.constants import (
    EXTERNAL_POOL_LIMIT,
    MAC_POOL_LIMIT,
    TDX_POOL_SIZE,
    TDX_TIMEOUT,
)

log = logging.getLogger(__name__)


def finite_metric(symbol: str, field: str, value: float | None) -> float | None:
    if value is not None and not isfinite(value):
        log.warning("eltdx %s invalid %s=%s", symbol, field, value)
        return None
    return value


def request[T](label: str, callback: Callable[[], T]) -> T | None:
    try:
        return callback()
    except (EltdxError, OSError) as error:
        log.warning("eltdx %s unavailable: %s", label, error)
        return None


def tdx_client(*, pool_size: int | None = None) -> TdxClient:
    return TdxClient.from_hosts(
        timeout=TDX_TIMEOUT, pool_size=pool_size, probe_hosts=False
    )


class ClientPool[T: (TdxClient, MacClient, ExTdxClient)]:
    """Named collectors keep connections warm. Anonymous reads only borrow them."""

    def __init__(self, factory: Callable[[], T], *, limit: int | None = None):
        self._factory = factory
        self._limit = limit
        self._condition = Condition()
        self._owners: set[str] = set()
        self._idle: list[T] = []
        self._active = 0
        self._shared: T | None = None

    @contextmanager
    def borrow(self, name: str | None = None) -> Generator[T, None, None]:
        with self._condition:
            if self._limit is None:
                # The 7709 transport schedules concurrent requests internally.
                if self._shared is None:
                    self._shared = self._factory()
                client = self._shared
            else:
                while self._active >= self._limit:
                    self._condition.wait()
                client = self._idle.pop() if self._idle else self._factory()
            self._active += 1
            if name is not None:
                self._owners.add(name)
        try:
            yield client
        finally:
            with self._condition:
                self._active -= 1
                if self._limit is not None:
                    self._idle.append(client)
                self._condition.notify()
                expired = self._drain_unused()
            for item in expired:
                request("close", item.close)

    def _drain_unused(self) -> list[T]:
        if self._owners:
            return []
        expired, self._idle = self._idle, []
        if self._shared is not None and not self._active:
            expired.append(self._shared)
            self._shared = None
        return expired

    def release(self, name: str | None = None) -> None:
        with self._condition:
            if name is None:
                self._owners.clear()
            else:
                self._owners.discard(name)
            expired = self._drain_unused()
        for client in expired:
            request("close", client.close)


class MarketPools:
    def __init__(self) -> None:
        self.tdx = ClientPool(lambda: tdx_client(pool_size=TDX_POOL_SIZE))
        self.mac = ClientPool(
            lambda: MacClient(timeout=TDX_TIMEOUT), limit=MAC_POOL_LIMIT
        )
        self.external = ClientPool(
            lambda: ExTdxClient(timeout=TDX_TIMEOUT), limit=EXTERNAL_POOL_LIMIT
        )

    def release(self, name: str | None = None) -> None:
        for pool in (self.tdx, self.mac, self.external):
            pool.release(name)


market_pools = MarketPools()
