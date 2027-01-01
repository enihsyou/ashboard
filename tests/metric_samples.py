from collections import Counter
from threading import Event
from typing import get_args
from unittest import TestCase
from unittest.mock import patch

from ashboard import metrics


def expect_metric(test: TestCase, name: str, delta: float, **labels: str) -> None:
    """核对单条指标在测试期间的增量，支持尚未安装监控路由的单元测试。"""
    test.enterContext(patch.object(metrics, "enabled", True))

    def value() -> float:
        return metrics.registry.get_sample_value("ashboard_" + name, labels) or 0

    before = value()
    test.addCleanup(
        lambda: test.assertAlmostEqual(value() - before, delta, msg=(name, labels))
    )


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
    labels = {"source": source, "op": op}
    expect_metric(test, "upstream_requests_total", success, **labels, result="success")
    expect_metric(test, "upstream_requests_total", error, **labels, result="error")
    expect_metric(
        test, "upstream_request_duration_seconds_count", success + error, **labels
    )


def cache_waiter(test: TestCase, cache: metrics.Cache) -> Event:
    """第二个请求已加入同一在途读取后，允许首个请求完成。"""
    waiting = Event()

    def observe(name, result, count):
        metrics.cache_lookup(name, result, count)
        if name == cache and result == "wait" and count:
            waiting.set()

    test.enterContext(patch("ashboard.cache_utils.cache_lookup", observe))
    return waiting
