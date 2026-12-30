import unittest
from datetime import date, datetime, timedelta
from threading import Event
from unittest.mock import Mock, patch

from ashboard.calendar import SHANGHAI
from ashboard.limits import LimitHistory
from ashboard.models import BreadthCounts, BreadthPoint, Observation, UpDownCount
from ashboard.service import MarketService

NOW = datetime(2026, 12, 17, 10, 15, 30, tzinfo=SHANGHAI)


def point(time: str) -> BreadthPoint:
    return BreadthPoint(time=time, movers=UpDownCount(up=100, down=200))


class LimitTests(unittest.IsolatedAsyncioTestCase):
    async def test_slow_history_only_fills_gaps(self):
        ready = Event()

        def read():
            ready.wait(2)
            return {
                minute: UpDownCount(up=100, down=200) for minute in ["10:15", "10:16"]
            }

        fetch = Mock(side_effect=read)
        service = MarketService(Mock(), "test", read_limits=fetch)
        with patch("ashboard.service.datetime", wraps=datetime) as clock:
            clock.now.return_value = NOW
            await service._publish(
                Observation(
                    trade_date=date(2026, 12, 17),
                    breadth_points=[point("10:15"), point("10:16")],
                )
            )
            task = service._limit_task
            assert task is not None
            self.assertEqual(len(service.series.breadth), 2)
            before = service.series.breadth
            await service._publish(
                Observation(breadth=BreadthCounts(limits=UpDownCount(up=47, down=0)))
            )
            self.assertIsNone(before[-1].limits)
            self.assertEqual(
                service.series.breadth[-1].limits, UpDownCount(up=47, down=0)
            )
            ready.set()
            await task
            clock.now.return_value = NOW + timedelta(minutes=1)
            await service._publish(
                Observation(breadth=BreadthCounts(limits=UpDownCount(up=48, down=1)))
            )
            service._limits.retry_at = 0
            await service._publish(
                Observation(
                    breadth_points=[point("10:15"), point("10:16"), point("10:17")]
                )
            )
            self.assertEqual(
                [p.limits for p in service.series.breadth],
                [
                    UpDownCount(up=100, down=200),
                    UpDownCount(up=47, down=0),
                    UpDownCount(up=48, down=1),
                ],
            )
            self.assertIs(service._limit_task, task)
            fetch.assert_called_once()
            await service._publish(Observation(trade_date=date(2026, 12, 18)))
            self.assertEqual(service._limits.values, {})

    def test_lunch_and_missing_minutes(self):
        history = LimitHistory(date(2026, 12, 17), [])
        counts = Observation(breadth=BreadthCounts(limits=UpDownCount(up=9, down=1)))
        history.apply(counts, [], NOW.replace(hour=11, minute=29))
        history.apply(counts, [], NOW.replace(hour=12))
        self.assertEqual(history.values, {"11:30": UpDownCount(up=9, down=1)})
        update = Observation(breadth_points=[point("11:30"), point("13:01")])
        self.assertFalse(history.apply(update, [], NOW.replace(hour=13, minute=0)))
        assert isinstance(update.breadth_points, list)
        self.assertEqual(update.breadth_points[0].limits, UpDownCount(up=9, down=1))
        self.assertTrue(history.apply(update, [], NOW.replace(hour=13, minute=1)))
