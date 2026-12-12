import logging
from collections.abc import Callable, Generator
from contextlib import contextmanager

from eltdx import TdxClient
from eltdx.exceptions import EltdxError

log = logging.getLogger(__name__)


def request[T](label: str, callback: Callable[[], T]) -> T | None:
    try:
        return callback()
    except (EltdxError, OSError) as error:
        log.warning("eltdx %s unavailable: %s", label, error)
        return None


def tdx_client(*, pool_size: int | None = None) -> TdxClient:
    return TdxClient.from_hosts(timeout=3, pool_size=pool_size, probe_hosts=False)


@contextmanager
def one_off_client(*, pool_size: int | None = None) -> Generator[TdxClient, None, None]:
    # TdxClient.__enter__ connects eagerly. Keep connection errors inside request().
    client = tdx_client(pool_size=pool_size)
    try:
        yield client
    finally:
        request("close", client.close)
