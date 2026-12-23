"""Shared synchronous reads run in worker threads, outside the event loop."""

from collections.abc import Callable, Iterable
from concurrent.futures import Future
from math import inf
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from time import monotonic


def atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # A unique file in the destination directory keeps the rename atomic.
    with NamedTemporaryFile(dir=path.parent, delete_on_close=False) as temp:
        temp.write(data)
        temp.close()
        Path(temp.name).replace(path)


class SingleFlightCache[K, V]:
    """Batch only the keys this caller owns. Other readers share their futures."""

    def __init__(self, capacity: int):
        self._capacity = capacity
        self._values: dict[K, tuple[float, V]] = {}
        self._pending: dict[K, Future[V | None]] = {}
        self._lock = Lock()

    def get(
        self,
        key: K,
        load: Callable[[], V],
        *,
        ttl: Callable[[V], float] = lambda _: inf,
    ) -> V:
        return self.get_many([key], lambda _: {key: load()}, ttl=ttl)[key]

    def get_many(
        self,
        keys: Iterable[K],
        load: Callable[[dict[K, V | None]], dict[K, V]],
        *,
        ttl: Callable[[V], float],
    ) -> dict[K, V]:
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
                    missing[key] = cached[1] if cached else None

        # Complete our own keys before waiting on overlapping batches.
        if missing:
            try:
                loaded = load(missing)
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
