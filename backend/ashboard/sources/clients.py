import logging
from collections.abc import Callable, Generator
from contextlib import contextmanager
from math import isfinite
from threading import Condition
from time import monotonic
from typing import Any, NamedTuple

from eltdx import MacClient as BaseMacClient
from eltdx import TdxClient
from eltdx.exceptions import (
    ConnectionClosedError,
    EltdxError,
    ResponseTimeoutError,
    TransportError,
)
from eltdx.mac.codec import HEADER_SIZE, decompress_mac_body, parse_mac_header
from eltdx.mac.commands import BaseCommand
from eltdx.mac.transport import MacConnection, SocketFactory
from eltdx.transport.actor import TcpState
from eltdx.transport.pool import PooledSocketTransport

from ashboard import metrics
from ashboard.metrics import Source, upstream

TDX_TIMEOUT = 3  # Seconds.
TDX_POOL_SIZE = 6
MAC_POOL_LIMIT = 4

log = logging.getLogger(__name__)


class _MacConnection(MacConnection):
    """Fail fast on setup timeouts and frame-command mismatches to prevent TCP stream desync."""

    _setup_commands: tuple[bytes, ...]

    def _send_setup(self) -> None:
        for cmd_bytes in self._setup_commands:
            assert self._sock is not None
            try:
                self._sock.sendall(cmd_bytes)
                hdr = parse_mac_header(self._recv_exact(HEADER_SIZE))
                if hdr.zipsize > 0:
                    self._recv_exact(hdr.zipsize)
            except TimeoutError as exc:
                raise ResponseTimeoutError(f"握手超时: {exc}") from exc
            except OSError as exc:
                raise ConnectionClosedError(f"握手通信错误: {exc}") from exc

    def execute[R](self, cmd: BaseCommand[R]) -> R:
        if self._sock is None:
            raise TransportError("未连接，请先调用 connect()")
        request_bytes = cmd.build_request()
        try:
            self._sock.sendall(request_bytes)
            header = parse_mac_header(self._recv_exact(HEADER_SIZE))
            raw_body = self._recv_exact(header.zipsize)
        except TimeoutError as exc:
            raise ResponseTimeoutError(f"请求超时: {exc}") from exc
        except OSError as exc:
            raise ConnectionClosedError(f"通信错误: {exc}") from exc
        expected = getattr(cmd, "MSG_ID", None)
        actual = header.method >> 16
        if expected is not None and actual != expected:
            raise TransportError(
                f"MAC 响应命令不匹配: expected={expected:#06x}, actual={actual:#06x}"
            )
        return cmd.parse_response(decompress_mac_body(header, raw_body))


class _MacRoute(NamedTuple):
    connection: MacConnection
    node: int


class MacClient(BaseMacClient):
    """Close MAC sockets on any execution failure so poisoned connections cannot stay in the pool."""

    _last_read: _MacRoute | None = None

    # eltdx initializes these attributes in its native extension.
    _port: int
    _timeout: float
    _socket_factory: SocketFactory | None

    def connect(self) -> None:
        last_exc: TransportError | None = None
        hosts = self.hosts
        for offset in range(len(hosts)):
            idx = (self._host_index + offset) % len(hosts)
            conn = _MacConnection(
                hosts[idx],
                self._port,
                self._timeout,
                socket_factory=self._socket_factory,
            )
            try:
                with metrics.mac_connection(idx + 1):
                    conn.connect()
            except TransportError as exc:
                last_exc = exc
                conn.close()
                continue
            previous = self._conn
            self._host_index = idx
            self._conn = conn
            if previous is not None and previous is not conn:
                previous.close()
            return
        raise last_exc or TransportError("无可用 MAC 服务器")

    def _execute(self, cmd: Any) -> Any:
        if self._conn is None:
            self.connect()
        try:
            return self._execute_once(cmd)
        except TransportError:
            self._host_index = (self._host_index + 1) % len(self.hosts)
            self.connect()
            return self._execute_once(cmd)

    def _execute_once(self, cmd: Any) -> Any:
        assert self._conn is not None
        with upstream("mac", mac_node=self._host_index + 1):
            try:
                return self._conn.execute(cmd)
            except Exception:
                self.close()
                raise


def record_mac_read(client: BaseMacClient, key: str | int) -> None:
    """读取指定指数或一页异动成功后记录实际连接，空借和预热不改变偏好。"""
    if isinstance(client, MacClient) and client._conn is not None:
        client._last_read = _MacRoute(client._conn, client._host_index)
    metrics.mac_route(client, key)


def finite_metric(symbol: str, field: str, value: float | None) -> float | None:
    """清洗可选行情指标，非有限值记为缺失，保留零和负数。"""
    if value is not None and not isfinite(value):
        log.warning("eltdx %s invalid %s=%s", symbol, field, value)
        return None
    return value


def request[T](
    label: str, callback: Callable[[], T], *, source: Source | None = None
) -> T | None:
    """同步调用行情源，连接或 eltdx 异常记入日志并返回 None。指定来源时计入监控。"""
    try:
        if source is None:
            return callback()
        with upstream(source):
            return callback()
    except (EltdxError, OSError) as error:
        log.warning("eltdx %s unavailable: %s", label, error)
        return None


def tdx_client(*, pool_size: int | None = None) -> TdxClient:
    return TdxClient.from_hosts(
        timeout=TDX_TIMEOUT, pool_size=pool_size, probe_hosts=False
    )


class ClientPool[T: (TdxClient, BaseMacClient)]:
    """Named collectors keep connections warm. Anonymous reads only borrow them."""

    def __init__(self, factory: Callable[[], T], *, limit: int | None = None):
        self._factory = factory
        self._limit = limit
        self._tdx_size: int | None = None
        self._condition = Condition()
        self._owners: set[str] = set()
        self._idle: list[T] = []
        self._preferred: dict[str, _MacRoute] = {}
        self._active = 0
        self._waiting = 0
        self._shared: T | None = None

    @staticmethod
    def tdx(size: int) -> ClientPool[TdxClient]:
        """按底层连接槽位数创建共享池，首次借用时才创建客户端。"""
        pool = ClientPool(lambda: tdx_client(pool_size=size))
        pool._tdx_size = size
        return pool

    def _take_mac(self, name: str | None, limit: int) -> T:
        route = self._preferred.get(name) if name is not None else None
        if route is None:
            return self._idle.pop() if self._idle else self._factory()

        # 客户端借给其他业务后可能已切换节点，须比较实际 TCP 连接。
        same_node = disconnected = None
        for index, client in enumerate(self._idle):
            assert isinstance(client, MacClient)
            if client._conn is route.connection:
                return self._idle.pop(index)
            if client._conn is None:
                disconnected = index
            elif client._host_index == route.node:
                same_node = index
        if same_node is not None:
            return self._idle.pop(same_node)
        if disconnected is not None:
            client = self._idle.pop(disconnected)
        elif self._active + len(self._idle) < limit:
            client = self._factory()
        else:
            return self._idle.pop()

        # 首条命令在锁外建连。保留候选顺序，确保节点指标和故障切换一致。
        assert isinstance(client, MacClient)
        client._host_index = route.node
        return client

    def _return_mac(self, client: T, name: str | None) -> None:
        self._idle.append(client)
        if not isinstance(client, MacClient) or client._last_read is None:
            return
        if name in {"index charts", "anomalies"} and name in self._owners:
            self._preferred[name] = client._last_read
        client._last_read = None

    @contextmanager
    def borrow(self, name: str | None = None) -> Generator[T]:
        """借用连接。传入采集器名称可在归还后保持连接，停采时须调用 release。"""
        wait = None
        with self._condition:
            if self._limit is None:
                # The 7709 transport schedules concurrent requests internally.
                if self._shared is None:
                    self._shared = self._factory()
                client = self._shared
            else:
                limit = self._limit
                if self._active >= limit:
                    started = monotonic()
                    self._waiting += 1
                    try:
                        self._condition.wait_for(lambda: self._active < limit)
                    finally:
                        self._waiting -= 1
                    wait = monotonic() - started
                client = self._take_mac(name, limit)
            self._active += 1
            if name is not None:
                self._owners.add(name)
        broken = False
        try:
            if self._limit is not None:
                metrics.mac_borrow(wait)
            yield client
        except Exception:
            broken = self._limit is not None
            raise
        finally:
            with self._condition:
                self._active -= 1
                if self._limit is not None and not broken:
                    self._return_mac(client, name)
                self._condition.notify()
                expired = self._drain_unused()
            if broken:
                request("close", client.close)
            for item in expired:
                request("close", item.close)

    def occupancy(self) -> metrics.PoolUsage:
        """返回已占用槽位和排队数。共享 TDX 客户端的借用次数与底层连接数无关。"""
        with self._condition:
            if self._limit is not None:
                return metrics.PoolUsage(self._limit, self._active, self._waiting)
            # 具名采集器归还共享客户端后，TCP 仍可保持就绪。
            if self._shared is None:
                assert self._tdx_size is not None
                return metrics.PoolUsage(self._tdx_size)
            assert isinstance(self._shared, TdxClient)
            transport = self._shared.transport
            assert isinstance(transport, PooledSocketTransport)
            snapshot = transport.diagnostics
            broker = snapshot.broker
            return metrics.PoolUsage(
                capacity=transport.pool_size,
                busy=broker.active_leases if broker else 0,
                waiting=broker.waiter_count + broker.pin_waiter_count if broker else 0,
                ready=sum(
                    actor.tcp_state is TcpState.READY for actor in snapshot.actors
                ),
            )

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
                self._preferred.clear()
            else:
                self._owners.discard(name)
                self._preferred.pop(name, None)
            expired = self._drain_unused()
        for client in expired:
            request("close", client.close)


class MarketPools:
    def __init__(self) -> None:
        self.tdx = ClientPool.tdx(TDX_POOL_SIZE)
        self.mac = ClientPool(
            lambda: MacClient(timeout=TDX_TIMEOUT), limit=MAC_POOL_LIMIT
        )

    def sample_metrics(self) -> None:
        """按各池的容量记录当前占用，不建立连接。"""
        metrics.sample_pool("tdx", self.tdx.occupancy())
        metrics.sample_pool("mac", self.mac.occupancy())

    def release(self, name: str | None = None) -> None:
        for pool in (self.tdx, self.mac):
            pool.release(name)


market_pools = MarketPools()
