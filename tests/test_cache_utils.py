from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from unittest import TestCase
from unittest.mock import patch

from ashboard.cache_utils import LruCache, SingleFlightCache, atomic_write


class LruCacheTests(TestCase):
    def test_get_promotes_hits_but_peek_preserves_order(self):
        cache = LruCache[str, int](2)
        self.assertIsNone(cache.get("a"))
        cache.put("a", 0)
        cache.put("b", 1)
        self.assertEqual(cache.get("a"), 0)
        self.assertEqual(cache.peek("b"), 1)
        cache.put("c", 2)
        self.assertEqual(len(cache), 2)
        self.assertNotIn("b", cache)
        self.assertIn("a", cache)
        self.assertEqual(cache.get("c"), 2)

    def test_overwrite_promotes_existing_key(self):
        cache = LruCache[str, int](2)
        cache.put("a", 1)
        cache.put("b", 2)
        cache.put("a", 3)
        cache.put("c", 4)
        self.assertEqual(cache.get("a"), 3)
        self.assertIsNone(cache.peek("b"))

    def test_clear_empties_entries_and_rejects_non_positive_capacity(self):
        cache = LruCache[int, int](3)
        for key in range(3):
            cache.put(key, key)
        self.assertEqual(len(cache), 3)
        cache.clear()
        self.assertFalse(cache)
        self.assertIsNone(cache.get(0))
        with self.assertRaises(ValueError):
            LruCache[int, int](0)


class CacheUtilsTests(TestCase):
    def test_batch_eviction_keeps_recent_memory_hit(self):
        cache = SingleFlightCache[str, int]("price_profile", 2)
        cache.get("a", lambda: 1)
        cache.get("b", lambda: 2)
        rows = cache.get_many(["a", "c"], lambda _: {"c": 3}, ttl=lambda _: 30)
        self.assertEqual(rows, {"a": 1, "c": 3})
        self.assertEqual(cache.get("a", lambda: 4), 1)
        self.assertEqual(cache.get("b", lambda: 5), 5)

    def test_missing_refresh_does_not_promote_expired_value(self):
        cache = SingleFlightCache[str, int]("price_profile", 2)
        cache.get("a", lambda: 1, ttl=lambda _: 0)
        cache.get("b", lambda: 2)

        def load(missing):
            self.assertEqual(missing, {"a": 1, "c": None})
            return {"c": 3}

        cache.get_many(["a", "c"], load, ttl=lambda _: 30)
        self.assertEqual(cache.get("b", lambda: 4), 2)

    def test_overlapping_batches_share_reads_without_blocking_other_keys(self):
        cache = SingleFlightCache[str, int]("price_profile", 3)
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
        cache = SingleFlightCache[str, int]("price_profile", 1)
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
