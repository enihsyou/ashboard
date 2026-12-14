from datetime import date, datetime, timedelta
from unittest import TestCase

from eltdx.models.kline import KlineBar

from ashboard.schedule import SHANGHAI
from ashboard.sources.etf import summarize


def bar(day: date, minute: int, amount: float) -> KlineBar:
    clock = minute + (571 if minute < 120 else 661)
    if clock == 690:
        clock = 780
    stamp = datetime(
        day.year, day.month, day.day, clock // 60, clock % 60, tzinfo=SHANGHAI
    )
    return KlineBar(
        stamp, 1, 1, 1, 1, 1000, 1000, 1000, 1000, 1000, 0, 0, 0, 2, amount, 0, 0, 0, 0
    )


class EtfTests(TestCase):
    def test_completed_only_alias_and_refresh(self):
        now = datetime(2026, 12, 14, 11, 30, 5, tzinfo=SHANGHAI)
        day = now.date()
        rows = [bar(day, i, i) for i in range(121)]
        morning = summarize(rows, day, now)
        self.assertEqual(len(morning.points), 120)
        self.assertEqual(morning.points[-1].index, 119)
        self.assertEqual(morning.means, [])
        updated = summarize(
            [bar(day, 119, 999), bar(day, 120, 33)],
            day,
            now.replace(hour=13, minute=1),
            morning,
        )
        self.assertEqual(len(updated.points), 121)
        self.assertEqual(updated.points[119].amount, 999)
        self.assertEqual(updated.points[120].amount, 33)

    def test_complete_history_only(self):
        now = datetime(2026, 12, 14, 15, 0, tzinfo=SHANGHAI)
        day = now.date()
        rows = [
            bar(day - timedelta(days=n), i, n + i)
            for n in range(1, 23)
            for i in range(240)
        ]
        rows.pop(0)
        data = summarize(rows, day, now)
        self.assertEqual(len(data.means), 240)
        self.assertEqual(data.means[0], 11.5)
        self.assertEqual(data.means[-1], 250.5)
        self.assertEqual(data.points, [])
