import unittest
from datetime import date, datetime, timedelta
from threading import Event
from unittest.mock import Mock, patch

from ashboard.calendar import SHANGHAI
from ashboard.limits import LimitHistory
from ashboard.models import BreadthCounts, BreadthPoint, MarketUpdate
from ashboard.service import MarketService

NOW = datetime(2026, 12, 17, 10, 15, 30, tzinfo=SHANGHAI)


def point(time: str) -> BreadthPoint:
    return BreadthPoint(time=time, up=100, down=200)


class LimitTests(unittest.IsolatedAsyncioTestCase):
    async def test_slow_history_only_fills_gaps(self):
        ready = Event()

        def read():
            ready.wait(2)
            return [point("10:15"), point("10:16")]

        fetch = Mock(side_effect=read)
        service = MarketService(Mock(), "test", read_limits=fetch)
        with patch("ashboard.service.datetime", wraps=datetime) as clock:
            clock.now.return_value = NOW
            await service._publish(
                MarketUpdate(
                    trade_date=date(2026, 12, 17),
                    breadth_points=[point("10:15"), point("10:16")],
                )
            )
            task = service._limit_task
            assert task is not None
            self.assertEqual(len(service.snapshot.breadth.points), 2)
            before = service.snapshot.breadth.points
            await service._publish(
                MarketUpdate(breadth_counts=BreadthCounts(limit_up=47, limit_down=0))
            )
            self.assertIsNone(before[-1].limit_up)
            self.assertEqual(service.snapshot.breadth.points[-1].limit_up, 47)
            ready.set()
            await task
            clock.now.return_value = NOW + timedelta(minutes=1)
            await service._publish(
                MarketUpdate(breadth_counts=BreadthCounts(limit_up=48, limit_down=1))
            )
            service._retry_limits_at = 0
            await service._publish(
                MarketUpdate(
                    breadth_points=[point("10:15"), point("10:16"), point("10:17")]
                )
            )
            self.assertEqual(
                [(p.limit_up, p.limit_down) for p in service.snapshot.breadth.points],
                [(100, 200), (47, 0), (48, 1)],
            )
            self.assertIs(service._limit_task, task)
            fetch.assert_called_once()
            await service._publish(MarketUpdate(trade_date=date(2026, 12, 18)))
            self.assertEqual(service._limits.values, {})

    def test_lunch_and_missing_minutes(self):
        history = LimitHistory(date(2026, 12, 17), [])
        counts = MarketUpdate(breadth_counts=BreadthCounts(limit_up=9, limit_down=1))
        history.apply(counts, [], NOW.replace(hour=11, minute=29))
        history.apply(counts, [], NOW.replace(hour=12))
        self.assertEqual(history.values, {"11:30": (9, 1)})
        update = MarketUpdate(breadth_points=[point("11:30"), point("13:01")])
        self.assertFalse(history.apply(update, [], NOW.replace(hour=13, minute=0)))
        assert isinstance(update.breadth_points, list)
        self.assertEqual(update.breadth_points[0].limit_up, 9)
        self.assertTrue(history.apply(update, [], NOW.replace(hour=13, minute=1)))
