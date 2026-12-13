import unittest
from unittest.mock import patch

from pydantic import ValidationError

from ashboard.models import (
    BreadthCounts,
    BreadthDistribution,
    BreadthDistributionStats,
    BreadthPoint,
    Feed,
    MarketUpdate,
    PricePoint,
    Quote,
    ShanghaiFunding,
)
from ashboard.service import MarketService, _CollectionSchedule, apply_update
from ashboard.sources.eltdx import EltdxSource


class IncrementTests(unittest.IsolatedAsyncioTestCase):
    def test_only_shanghai_funding_accepts_an_explicit_null(self):
        for field in MarketUpdate.model_fields:
            if field != "shanghai_funding":
                with self.subTest(field=field), self.assertRaises(ValidationError):
                    MarketUpdate.model_validate({field: None})
        clear = MarketUpdate(shanghai_funding=None)
        self.assertEqual(
            clear.model_dump(include=clear.model_fields_set), {"shanghai_funding": None}
        )

    async def test_replay_filters_failures_per_symbol_and_revision(self):
        order = ("B", "A")
        service = MarketService(EltdxSource(), "test", order)
        original = service.snapshot
        a = Quote(symbol="A", name="A", market="沪", currency="CNY", price=1)
        b = Quote(symbol="B", name="B", market="沪", currency="CNY", price=2)
        chart = Quote(
            symbol="A",
            name="A",
            market="沪",
            currency="CNY",
            chart_state="ready",
            points=[PricePoint(time="10:00", price=1)],
        )
        await service._publish(MarketUpdate(index_quotes=[a, b], index_charts=[chart]))
        first = service.snapshot
        failed_a = Quote(
            symbol="A", name="A", market="沪", currency="CNY", chart_state="failed"
        )
        failed_b = Quote(
            symbol="B", name="B", market="沪", currency="CNY", chart_state="failed"
        )
        await service._publish(MarketUpdate(index_charts=[failed_a, failed_b]))
        latest = a.model_copy(update={"price": 3})
        await service._publish(MarketUpdate(index_quotes=[latest]))

        revision, slow = await service.after(0)
        self.assertEqual(revision, 3)
        self.assertEqual(slow.index_charts, [chart, failed_b])
        self.assertEqual(slow.index_quotes, [latest, b])
        self.assertEqual(apply_update(original, slow, order), service.snapshot)
        _, recent = await service.after(1)
        self.assertEqual(recent.index_charts, [failed_b])
        self.assertEqual(recent.index_quotes, [latest])
        self.assertEqual(apply_update(first, recent, order), service.snapshot)
        self.assertEqual([q.symbol for q in service.snapshot.indexes], list(order))
        self.assertEqual(first.indexes[1].price, 1)
        _, last = await service.after(2)
        self.assertEqual(last.model_fields_set, {"generated_at", "index_quotes"})

    async def test_independent_breadth_sections_and_explicit_clears(self):
        service = MarketService(EltdxSource(), "test")
        stats = BreadthDistributionStats(mean_pct=0.25, median_pct=0)
        original = service.snapshot
        await service._publish(
            MarketUpdate(
                breadth_points=[BreadthPoint(time="10:00", up=10, down=20)],
                breadth_points_state="ready",
                shanghai_funding=ShanghaiFunding(main_net=15),
            )
        )
        first = service.snapshot
        await service._publish(
            MarketUpdate(
                breadth_distribution=BreadthDistribution(
                    feed=Feed(status="live"), stats=stats
                )
            )
        )
        await service._publish(
            MarketUpdate(
                breadth_counts=BreadthCounts(up=12),
                breadth_points=[],
                shanghai_funding=None,
            )
        )
        _, recent = await service.after(1)
        self.assertIn("shanghai_funding", recent.model_fields_set)
        self.assertIsNone(recent.shanghai_funding)
        self.assertNotIn("breadth_points_state", recent.model_fields_set)
        self.assertEqual(recent.breadth_points, [])
        self.assertEqual(apply_update(first, recent, ()), service.snapshot)
        _, slow = await service.after(0)
        self.assertEqual(apply_update(original, slow, ()), service.snapshot)
        self.assertEqual(service.snapshot.breadth.points_state, "ready")
        self.assertEqual(service.snapshot.breadth.distribution_feed.status, "live")
        self.assertEqual(service.snapshot.breadth.stats, stats)
        self.assertEqual(service.snapshot.breadth.up, 12)


class CollectionScheduleTests(unittest.TestCase):
    def test_closed_retries_reset_and_respect_session_boundaries(self):
        schedule = _CollectionSchedule("N225", 60)
        with patch("ashboard.service.market_schedule", return_value=(False, 600)):
            self.assertEqual(
                [schedule.delay(1, 601, True) for _ in range(4)], [59, 59, 59, 600]
            )
            self.assertEqual(schedule.delay(1, 601, False), 600)
            self.assertEqual(schedule.delay(1, 601, True), 59)
            self.assertEqual(schedule.delay(2, 1, True), 0)
            self.assertEqual(_CollectionSchedule("KS11", 60).delay(1, 601, True), 600)
        with patch("ashboard.service.market_schedule", return_value=(True, 3)):
            self.assertEqual(schedule.delay(1, 4, True), 3)
