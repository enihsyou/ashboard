import json
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from tests.market_fixtures import market_flow

from ashboard.calendar import SHANGHAI
from ashboard.closing import deadlines, finish
from ashboard.history import DaySeriesLog
from ashboard.models import (
    BreadthPoint,
    BreadthSeries,
    EtfMinute,
    EtfSeries,
    FlowPoint,
    Funding,
    FundingSeries,
    IndexPricePoint,
    IndexPriceSeries,
    OverseasPriceSeries,
    PricePoint,
    Series,
    TurnoverPoint,
    TurnoverSeries,
    UpDownCount,
)
from ashboard.series import coalesce_series, prefer_present


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.day = datetime.now(SHANGHAI).date()
        self.archive = DaySeriesLog(self.root)
        self.path = self.root / f"series-{self.day}.jsonl"

    def test_revisions_have_explicit_null_policy_and_keep_prior_snapshot(self):
        prior = IndexPricePoint(
            time="09:31", price=100, high=100, low=100, momentum=2, leading_value=90
        )
        changed = IndexPricePoint(
            time="09:31", price=101, high=101, low=101, momentum=0
        )
        tail = IndexPricePoint(time="09:32", price=102, high=102, low=102)
        merged = coalesce_series(
            [prior, tail], [changed], key=lambda p: p.time, merge=prefer_present
        )
        self.assertEqual(
            merged,
            [
                IndexPricePoint(
                    time="09:31",
                    price=101,
                    high=101,
                    low=101,
                    momentum=0,
                    leading_value=90,
                ),
                tail,
            ],
        )
        self.assertEqual(
            coalesce_series([prior], [changed], key=lambda p: p.time), [changed]
        )
        self.assertIsNone(changed.leading_value)
        self.assertEqual(prior.momentum, 2)

    def test_one_journal_restores_all_kinds_and_front_corrections(self):
        rows: list[Series] = [
            IndexPriceSeries(
                symbol="sh000001",
                trade_date=self.day,
                points=[
                    IndexPricePoint(
                        time="10:00", price=10, high=10, low=10, momentum=1
                    ),
                    IndexPricePoint(time="10:02", price=11, high=11, low=11),
                ],
            ),
            TurnoverSeries(
                trade_date=self.day,
                points=[TurnoverPoint(time="10:00", minute=1, total=2)],
            ),
            FundingSeries(
                trade_date=self.day,
                points=[FlowPoint(time="10:00", market=market_flow(1))],
            ),
            BreadthSeries(
                trade_date=self.day,
                points=[BreadthPoint(time="10:00", movers=UpDownCount(up=8, down=9))],
            ),
            EtfSeries(
                symbol="sh510300",
                trade_date=self.day,
                points=[
                    EtfMinute(index=1, price=3, high=3, low=3, amount=4, volume_lots=5)
                ],
                means=[1, 2],
            ),
        ]
        self.archive.append(rows)
        before = self.path.read_bytes()
        self.archive.append(
            [
                IndexPriceSeries(
                    symbol="sh000001",
                    trade_date=self.day,
                    points=[
                        IndexPricePoint(
                            time="10:00", price=20, high=20, low=20, momentum=0
                        ),
                        IndexPricePoint(time="10:01", price=15, high=15, low=15),
                    ],
                )
            ]
        )
        after = self.path.read_bytes()
        self.assertTrue(after.startswith(before))
        self.assertNotIn(b"10:02", after[len(before) :])
        restarted = DaySeriesLog(self.root)
        restored = restarted.read(self.day)
        for row in rows[1:]:
            self.assertEqual(restored[row.symbol], row)
        prices = restored["sh000001"]
        assert isinstance(prices, IndexPriceSeries)
        self.assertEqual([p.price for p in prices.points], [20, 15, 11])
        self.assertEqual(prices.points[0].momentum, 0)
        restarted.append(list(restored.values()))
        self.assertEqual(self.path.read_bytes(), after)

    def test_old_flat_flow_is_skipped_without_losing_the_next_record(self):
        old = {
            "kind": "funding",
            "symbol": "funding",
            "trade_date": self.day.isoformat(),
            "points": [{"time": "09:31", "main_net": 42}],
        }
        fresh = FundingSeries(
            trade_date=self.day, points=[FlowPoint(time="09:32", market=market_flow(2))]
        )
        self.path.write_text(
            json.dumps(old) + "\n" + fresh.model_dump_json() + "\n", encoding="utf8"
        )
        with self.assertLogs("ashboard.history", "WARNING") as logs:
            restored = DaySeriesLog(self.root).read(self.day)
        self.assertIn("line 1", logs.output[0])
        self.assertEqual(restored, {"funding": fresh})

    def test_torn_tail_and_separate_overseas_date(self):
        self.path.write_bytes(b'{"partial":')
        earlier = self.day - timedelta(days=1)
        rows: list[Series] = [
            OverseasPriceSeries(
                symbol="N225",
                trade_date=earlier,
                points=[PricePoint(time="08:01", price=12)],
            ),
            FundingSeries(
                trade_date=self.day,
                points=[FlowPoint(time="09:31", market=market_flow(0))],
            ),
        ]
        with self.assertLogs("ashboard.history", "WARNING"):
            self.archive.append(rows)
            saved = DaySeriesLog(self.root)
            self.assertEqual(saved.read(self.day), {"funding": rows[1]})
            self.assertEqual(saved.read(earlier), {"N225": rows[0]})

    def test_disabled_archive_and_closing_without_subscribers(self):
        friday = datetime(2026, 12, 18, 15, 0, tzinfo=SHANGHAI)
        times = deadlines(friday)
        self.assertEqual(times[friday.replace(minute=1)], ["funding", "index charts"])
        self.assertIn("HZ5017", times[friday.replace(hour=16, minute=1)])
        self.assertEqual(min(deadlines(friday.replace(hour=17))).weekday(), 0)
        flow = Funding(points=[FlowPoint(time="15:00", market=market_flow(11))])
        with patch("ashboard.closing.read_dashboard_flow", return_value=flow) as fetch:
            finish(self.archive, "funding", friday.replace(hour=11, minute=31))
            fetch.assert_not_called()
            finish(self.archive, "funding", friday.replace(minute=1))
            fetch.assert_called_once()
        self.assertEqual(
            self.archive.read(friday.date())["funding"].points, flow.points
        )
        disabled = DaySeriesLog(None)
        self.assertFalse(disabled.read(friday.date()))
