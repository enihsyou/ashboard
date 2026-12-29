from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from unittest import TestCase
from unittest.mock import patch

from ashboard.cache_utils import SingleFlightCache, atomic_write


class CacheUtilsTests(TestCase):
    def test_overlapping_batches_share_reads_without_blocking_other_keys(self):
        cache = SingleFlightCache[str, int]("review", 3)
        started, other_loaded = Event(), Event()

        def first(missing):
            self.assertEqual(missing, {"a": None, "b": None})
            started.set()
            self.assertTrue(other_loaded.wait(2))
            return {"a": 0, "b": 2}

        def second(missing):
            self.assertEqual(missing, {"c": None})
            other_loaded.set()
            return {"c": 3}

        with ThreadPoolExecutor(2) as pool:
            read = pool.submit(cache.get_many, ["a", "b", "a"], first, ttl=lambda _: 30)
            self.assertTrue(started.wait(2))
            overlap = pool.submit(cache.get_many, ["a", "c"], second, ttl=lambda _: 30)
            self.assertEqual(read.result(timeout=3), {"a": 0, "b": 2})
            self.assertEqual(overlap.result(timeout=3), {"a": 0, "c": 3})
        self.assertEqual(cache.get("a", lambda: 4), 0)

    def test_expiry_supplies_previous_value_and_failed_load_can_retry(self):
        cache = SingleFlightCache[str, int]("review", 1)
        with patch("ashboard.cache_utils.monotonic", return_value=5) as clock:
            cache.get("a", lambda: 1, ttl=lambda _: 10)
            clock.return_value = 15

            def fail(missing):
                self.assertEqual(missing, {"a": 1})
                raise OSError("offline")

            with self.assertRaisesRegex(OSError, "offline"):
                cache.get_many(["a"], fail, ttl=lambda _: 10)
            self.assertEqual(cache.get("a", lambda: 2), 2)
            cache.get("b", lambda: 3)
            self.assertEqual(cache.get("a", lambda: 4), 4)

    def test_atomic_write_preserves_original_and_cleans_temp_on_failure(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "cache" / "snapshot.json"
            atomic_write(path, b"initial")
            with (
                patch.object(Path, "replace", side_effect=OSError("full")),
                self.assertRaisesRegex(OSError, "full"),
            ):
                atomic_write(path, b"incomplete")
            self.assertEqual(path.read_bytes(), b"initial")
            self.assertEqual(list(path.parent.iterdir()), [path])
            atomic_write(path, b"updated")
            self.assertEqual(path.read_bytes(), b"updated")
