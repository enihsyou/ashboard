"""Shared synchronous reads run in worker threads, outside the event loop."""

import gzip
import logging
import zlib
from collections import OrderedDict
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


class LruCache[K, V]:
    """按最近使用顺序保存有限数量的条目。"""

    def __init__(self, capacity: int):
        if capacity <= 0:
            raise ValueError("LruCache capacity must be positive")
        self._capacity = capacity
        self._entries: OrderedDict[K, V] = OrderedDict()

    def __len__(self) -> int:
        return len(self._entries)

    def __contains__(self, key: object) -> bool:
        return key in self._entries

    def values(self) -> Iterable[V]:
        """只读遍历，不改变淘汰顺序。多线程调用方须持有缓存锁。"""
        return self._entries.values()

    def peek(self, key: K) -> V | None:
        """读取条目但保留原顺序，供检查有效期时使用。"""
        return self._entries.get(key)

    def get(self, key: K) -> V | None:
        """命中时标记为最近使用，未命中返回 None。"""
        if key not in self._entries:
            return None
        self.touch(key)
        return self._entries[key]

    def touch(self, key: K) -> None:
        """确认 peek 读到的条目有效后，将它标记为最近使用。"""
        self._entries.move_to_end(key)

    def put(self, key: K, value: V) -> None:
        """写入或更新条目，超出容量时淘汰最久未使用的条目。"""
        self._entries[key] = value
        self.touch(key)
        if len(self) > self._capacity:
            self._entries.popitem(last=False)

    def remove_if(self, matches: Callable[[V], bool]) -> None:
        """删除满足条件的值，保留其余条目的使用顺序。"""
        for key in [key for key, value in self._entries.items() if matches(value)]:
            del self._entries[key]

    def clear(self) -> None:
        """清空所有条目。"""
        self._entries.clear()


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


def resident_entries(name: Cache) -> int:
    """汇总同类共享缓存的驻留键数，不触发读取或续期。"""
    return sum(len(cache._values) for cache in list(_caches) if cache._name == name)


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
        self._files = files
        self._values = LruCache[K, tuple[float, V]](capacity)
        self._pending: dict[K, Future[V | None]] = {}
        self._lock = Lock()
        _caches.add(self)

    def count_points(self, size: Callable[[V], int]) -> int:
        """汇总驻留点数，size 只能读取已缓存值的长度。"""
        with self._lock:
            return sum(size(value) for _, value in self._values.values())

    def expire(self, now: float) -> None:
        """以单调时钟秒数为界丢弃已过期的内存条目。"""
        with self._lock:
            self._values.remove_if(lambda entry: entry[0] <= now)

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
                cached = self._values.peek(key)
                if cached and now < cached[0]:
                    self._values.touch(key)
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
                for key, entry in entries.items():
                    self._values.put(key, entry)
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
