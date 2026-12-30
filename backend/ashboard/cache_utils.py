"""Shared synchronous reads run in worker threads, outside the event loop."""

import gzip
import logging
import zlib
from collections.abc import Callable, Iterable
from concurrent.futures import Future
from math import inf
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from time import monotonic
from typing import Any
from weakref import WeakSet

from pydantic import TypeAdapter

from ashboard.metrics import Cache, cache_lookup

log = logging.getLogger(__name__)


def atomic_write(path: Path, data: bytes) -> None:
    """创建所需目录并原子替换目标文件，写入失败时保留原文件。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    # A unique file in the destination directory keeps the rename atomic.
    with NamedTemporaryFile(dir=path.parent, delete_on_close=False) as temp:
        temp.write(data)
        temp.close()
        Path(temp.name).replace(path)


class HistoryFiles[K, V]:
    """One compressed file per closed session. The full key includes revisions."""

    def __init__(
        self,
        path: Callable[[K], Path],
        codec: TypeAdapter[tuple[K, V]],
        valid: Callable[[K, V], bool],
    ):
        self.path = path
        self.codec = codec
        self.valid = valid

    def read(self, key: K) -> V | None:
        """读取已收盘数据，文件损坏、版本键不符或校验失败均视为未命中。"""
        path = self.path(key)
        try:
            saved, value = self.codec.validate_json(gzip.decompress(path.read_bytes()))
        except FileNotFoundError:
            return None
        except (OSError, EOFError, zlib.error, ValueError) as error:
            log.warning("Cannot read history cache %s: %s", path, error)
            return None
        if saved != key or not self.valid(key, value):
            return None
        return value

    def store(self, key: K, value: V) -> None:
        """仅将通过校验的数据压缩落盘，写入失败时记录警告。"""
        if not self.valid(key, value):
            return
        path = self.path(key)
        try:
            data = self.codec.dump_json((key, value))
            atomic_write(path, gzip.compress(data, compresslevel=1))
        except OSError as error:
            log.warning("Cannot write history cache %s: %s", path, error)


_caches: WeakSet[SingleFlightCache[Any, Any]] = WeakSet()


def expire_caches() -> None:
    """空闲时只回收过期值，不取消在途读取或持有临时数据源的缓存。"""
    now = monotonic()
    for cache in list(_caches):
        cache.expire(now)


class SingleFlightCache[K, V]:
    """Batch only the keys this caller owns. Other readers share their futures."""

    def __init__(
        self, name: Cache, capacity: int, files: HistoryFiles[K, V] | None = None
    ):
        self._name: Cache = name
        self._capacity = capacity
        self._files = files
        self._values: dict[K, tuple[float, V]] = {}
        self._pending: dict[K, Future[V | None]] = {}
        self._lock = Lock()
        _caches.add(self)

    def expire(self, now: float) -> None:
        """以单调时钟秒数为界丢弃已过期的内存条目。"""
        with self._lock:
            for key, (deadline, _) in list(self._values.items()):
                if deadline <= now:
                    del self._values[key]

    def get(
        self,
        key: K,
        load: Callable[[], V],
        *,
        ttl: Callable[[V], float] = lambda _: inf,
    ) -> V:
        """在工作线程共享同键加载结果。ttl 返回有效秒数，默认不按时间过期。"""
        return self.get_many(
            [key], lambda _: {key: load()}, ttl=ttl, reuse_previous=False
        )[key]

    def get_many(
        self,
        keys: Iterable[K],
        load: Callable[[dict[K, V | None]], dict[K, V]],
        *,
        ttl: Callable[[V], float],
        reuse_previous: bool = True,
    ) -> dict[K, V]:
        """批量共享读取，ttl 以秒计。全量重载时关闭 reuse_previous，不向 load 传过期值。"""
        result: dict[K, V] = {}
        waiting: dict[K, Future[V | None]] = {}
        missing: dict[K, V | None] = {}
        with self._lock:
            now = monotonic()
            for key in dict.fromkeys(keys):
                cached = self._values.get(key)
                if cached and now < cached[0]:
                    result[key] = cached[1]
                elif key in self._pending:
                    waiting[key] = self._pending[key]
                else:
                    self._pending[key] = Future()
                    missing[key] = cached[1] if cached and reuse_previous else None

        cache_lookup(self._name, "memory", len(result))
        cache_lookup(self._name, "wait", len(waiting))
        # Complete our own keys before waiting on overlapping batches.
        if missing:
            try:
                loaded = self._load(missing, load)
                now = monotonic()
                entries = {
                    key: (now + ttl(value), value) for key, value in loaded.items()
                }
            except BaseException as error:
                with self._lock:
                    for key in missing:
                        self._pending.pop(key).set_exception(error)
                raise
            with self._lock:
                self._values.update(entries)
                while len(self._values) > self._capacity:
                    self._values.pop(next(iter(self._values)))
                for key in missing:
                    self._pending.pop(key).set_result(loaded.get(key))
            result.update(loaded)
        for key, flight in waiting.items():
            if (value := flight.result()) is not None:
                result[key] = value
        return result

    def _load(
        self,
        missing: dict[K, V | None],
        load: Callable[[dict[K, V | None]], dict[K, V]],
    ) -> dict[K, V]:
        # Keep disk I/O outside the lock, but inside the shared flight.
        hits: dict[K, V] = {}
        pending = missing
        if self._files:
            pending = {}
            for key, previous in missing.items():
                if (value := self._files.read(key)) is not None:
                    hits[key] = value
                else:
                    pending[key] = previous
            cache_lookup(self._name, "disk", len(hits))
        if not pending:
            return hits
        refresh = sum(previous is not None for previous in pending.values())
        cache_lookup(self._name, "refresh", refresh)
        cache_lookup(self._name, "load", len(pending) - refresh)
        fresh = load(pending)
        if not self._files:
            return fresh
        for key, value in fresh.items():
            self._files.store(key, value)
        return hits | fresh
