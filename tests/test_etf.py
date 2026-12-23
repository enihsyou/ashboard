from datetime import date, datetime, timedelta
from unittest import TestCase

from eltdx.models.kline import KlineBar

from ashboard.calendar import SHANGHAI
from ashboard.intraday import etf_delta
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

    def test_etf_delta_checks_retained_minutes_and_means_without_mutating_cache(self):
        now = datetime(2026, 12, 14, 10, 0, tzinfo=SHANGHAI)
        day = now.date()
        cached = summarize([bar(day, 0, 1), bar(day, 1, 2)], day, now)
        cached.means = [1.0] * 240
        first = etf_delta(cached, None, "sh510300", day)
        self.assertIsNone(cached.cursor)
        updated = summarize([bar(day, 1, 3), bar(day, 2, 4)], day, now, cached)
        delta = etf_delta(updated, first.cursor, "sh510300", day)
        self.assertEqual(delta.replace_from, 1)
        self.assertEqual(delta.means, [])
        self.assertEqual([p.amount for p in delta.points], [3, 4])
        self.assertEqual(len(updated.means), 240)
        self.assertEqual(len(updated.points), 3)
        self.assertIsNone(
            etf_delta(updated, first.cursor, "sh510050", day).replace_from
        )
        updated.means = [2.0] * 240
        revised = etf_delta(updated, first.cursor, "sh510300", day)
        self.assertIsNone(revised.replace_from)
        self.assertEqual(revised.means, updated.means)
        updated.points[0].amount = 5
        self.assertIsNone(
            etf_delta(updated, revised.cursor, "sh510300", day).replace_from
        )
