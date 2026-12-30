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


def expect_upstream(
    test: TestCase, source: metrics.Source, op: str, *, success: int = 0, error: int = 0
) -> None:
    """同时核对该业务入口的成功、失败和直方图样本增量。"""
    test.enterContext(patch.object(metrics, "enabled", True))

    def expect(name: str, delta: int, **labels: str):
        def value():
            return (
                metrics.registry.get_sample_value(
                    "ashboard_upstream_" + name, {"source": source, "op": op, **labels}
                )
                or 0
            )

        before = value()
        test.addCleanup(
            lambda: test.assertEqual(
                value() - before, delta, (source, op, name, labels)
            )
        )

    expect("requests_total", success, result="success")
    expect("requests_total", error, result="error")
    expect("request_duration_seconds_count", success + error)
