from collections import Counter
from typing import get_args
from unittest import TestCase
from unittest.mock import patch

from ashboard import metrics


def expect_lookups(test: TestCase, cache: metrics.Cache, **expected: int) -> None:
    """统计本测试期间该缓存的实际计数增量，未列出的路径应保持不变。"""

    def counts() -> Counter[str]:
        return Counter(
            {
                result: metrics.registry.get_sample_value(
                    "ashboard_cache_lookups_total", {"cache": cache, "result": result}
                )
                or 0
                for result in get_args(metrics.Lookup.__value__)
            }
        )

    test.enterContext(patch.object(metrics, "enabled", True))
    before = counts()
    test.addCleanup(lambda: test.assertEqual(counts() - before, Counter(expected)))
