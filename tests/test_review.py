import unittest
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from eltdx.models.kline import KlineBar

from ashboard.cache import TurnoverCache
from ashboard.calendar import SHANGHAI
from ashboard.constants import REVIEW_DAYS
from ashboard.models import (
    Feed,
    FlowPoint,
    FlowValues,
    MarketSnapshot,
    PricePoint,
    Quote,
)
from ashboard.sources.review import closed_days, review
from ashboard.sources.totals import MARKET_INDEXES


def bar(day: date, close: int) -> KlineBar:
    return KlineBar(
        time=datetime.combine(day, time(15), SHANGHAI),
        open=close,
        close=close,
        high=close,
        low=close,
        open_price_milli=close * 1000,
        close_price_milli=close * 1000,
        high_price_milli=close * 1000,
        low_price_milli=close * 1000,
        last_close_price_milli=None,
        volume_raw=0,
        amount_raw=0,
        volume_wire_value=0,
        volume_lots=0,
        amount=0,
        open_delta_raw=0,
        close_delta_raw=0,
        high_delta_raw=0,
        low_delta_raw=0,
    )


@dataclass
class Minute:
    time: datetime
    close: float
    up_count: int | None
    down_count: int
    amount: float
    open: float = 0
    high: float = 0
    low: float = 0


class ReviewTests(unittest.TestCase):
    def test_open_session_excluded_until_close(self):
        now = datetime(2026, 12, 11, 14, 59, tzinfo=SHANGHAI)
        rows = [
            bar(now.date() - timedelta(days=i), 10) for i in range(REVIEW_DAYS, -1, -1)
        ]
        self.assertEqual(closed_days(rows, now), [b.time.date() for b in rows[:-1]])
        self.assertEqual(
            closed_days(rows, now.replace(hour=15)), [b.time.date() for b in rows[1:]]
        )

    def setUp(self):
        friday, monday, tuesday = date(2025, 1, 3), date(2025, 1, 6), date(2025, 1, 7)
        daily = [bar(friday, 100), bar(monday, 105), bar(tuesday, 120)]
        minutes = [
            Minute(
                # The 120th bar carries TDX's 13:00 stamp instead of 11:30.
                time=row.time - timedelta(minutes=i + (90 if i > 120 else 0)),
                close=row.close,
                up_count=15,
                down_count=20,
                amount=row.close,
            )
            for row in daily
            for i in reversed(range(240))
        ]

        self.ticks = self.enterContext(
            patch("ashboard.sources.review.read_index_ticks", return_value=None)
        )
        self.daily_flow = self.enterContext(
            patch("ashboard.sources.review.read_daily_market_flow", return_value=None)
        )
        self.cache = self.enterContext(
            patch("ashboard.sources.review.SnapshotCache.read_day", return_value=None)
        )
        self.turnovers = TurnoverCache(None)
        self.monday = monday
        self.minutes = minutes
        self.overrides = {
            symbol: [Minute(row.time, 1, 3, 2, 5) for row in minutes]
            for symbol in MARKET_INDEXES[1:]
        }

        def get(symbols, *, period, **kwargs):
            if period == "day":
                return dict.fromkeys(symbols, SimpleNamespace(bars=daily))
            return {
                symbol: SimpleNamespace(bars=self.overrides.get(symbol, minutes))
                for symbol in symbols
            }

        connect = self.enterContext(patch("eltdx.TdxClient.from_hosts"))
        client = connect.return_value
        client.bars.get.side_effect = get
        self.trades = client.trades.all_history
        self.trades.return_value = SimpleNamespace(trading_date=monday, ticks=[])

    def monday_review(self) -> MarketSnapshot:
        snapshot = review(self.monday, self.turnovers)
        assert snapshot is not None
        return snapshot

    def test_trade_leading_fills_only_missing_minutes_and_checks_date(self):
        self.ticks.return_value = SimpleNamespace(
            close=105, charts=[SimpleNamespace(time=time(14, 57), avg=109, momentum=0)]
        )
        page = self.trades.return_value
        page.ticks = [
            SimpleNamespace(time_minutes=897, order_count=108100, price=104),
            SimpleNamespace(time_minutes=900, order_count=108250, price=105),
        ]
        points = self.monday_review().indexes[0].points
        self.assertEqual([p.leading_value for p in points[-3:]], [109, 108.1, 108.25])
        page.trading_date = date(2025, 1, 3)
        self.assertIsNone(self.monday_review().indexes[0].points[-1].leading_value)

    def test_monday_uses_friday_and_filters_newer_minutes(self):
        self.assertIsNone(review(date(2025, 1, 5), self.turnovers))
        snapshot = self.monday_review()
        self.assertEqual(snapshot.trade_date, date(2025, 1, 6))
        self.assertEqual(len(snapshot.indexes), 4)
        self.assertEqual(snapshot.indexes[0].change_pct, 5)
        self.assertEqual(snapshot.indexes[0].points[-1].price, 105)
        self.assertEqual(snapshot.breadth.up, 21)
        for series in (snapshot.breadth.points, snapshot.turnover.points):
            self.assertEqual(
                [p.time for p in series[118:121]], ["11:29", "11:30", "13:01"]
            )
        self.assertEqual(snapshot.turnover.points[-1].total, 27600)
        self.assertEqual(snapshot.previous_trade_date, date(2025, 1, 3))
        friday = self.turnovers.load(date(2025, 1, 3))
        assert friday
        self.assertEqual(friday[-1].total, 26400)

    def test_index_ticks_align_minute_ends_and_preserve_amount(self):
        self.ticks.return_value = SimpleNamespace(
            close=105,
            charts=[
                SimpleNamespace(time=time(11, 29), avg=106, momentum=0.1),
                SimpleNamespace(time=time(13), avg=104, momentum=-0.25),
                SimpleNamespace(time=time(14, 59), avg=107, momentum=0),
            ],
        )
        points = {p.time: p for p in self.monday_review().indexes[0].points}
        self.assertEqual(list(points)[118:121], ["11:29", "11:30", "13:01"])
        self.assertEqual(points["11:30"].leading_value, 106)
        self.assertEqual(points["11:30"].momentum, 0.1)
        self.assertEqual(points["13:01"].leading_value, 104)
        self.assertEqual(points["13:01"].momentum, -0.25)
        self.assertEqual(points["15:00"].leading_value, 107)
        self.assertEqual(points["15:00"].momentum, 0)
        self.assertEqual(points["15:00"].amount, 105)

    def test_review_uses_each_index_chart_and_reads_cache_once(self):
        def ticks(mac, symbol, day):
            self.assertEqual(day, self.monday)
            value = int(symbol[2:])
            return SimpleNamespace(
                close=105,
                charts=[SimpleNamespace(time=time(11, 29), avg=value, momentum=-value)],
            )

        self.ticks.side_effect = ticks
        quotes = self.monday_review().indexes
        self.cache.assert_called_once_with("eltdx", self.monday)
        for quote in quotes:
            point = quote.points[119]
            self.assertEqual(point.time, "11:30")
            self.assertEqual(point.leading_value, int(quote.symbol[2:]))
            self.assertEqual(point.momentum, -int(quote.symbol[2:]))

    def test_archive_zeros_do_not_erase_saved_momentum(self):
        self.ticks.return_value = SimpleNamespace(
            close=105,
            charts=[
                SimpleNamespace(time=time(14, 58), avg=106, momentum=0),
                SimpleNamespace(time=time(14, 59), avg=107, momentum=0),
            ],
        )
        self.cache.return_value = SimpleNamespace(
            indexes=[
                Quote(
                    symbol="sz399006",
                    name="创业板指",
                    market="深",
                    currency="CNY",
                    chart_feed=Feed(
                        as_of=datetime.combine(self.monday, time(14, 59), SHANGHAI)
                    ),
                    points=[PricePoint(time="14:59", price=105, momentum=0.15)],
                )
            ]
        )
        indexes = self.monday_review().indexes
        self.assertIsNone(indexes[0].points[-2].momentum)
        points = indexes[2].points
        self.assertEqual(points[-2].momentum, 0.15)
        self.assertIsNone(points[-1].momentum)
        self.assertEqual(points[-1].leading_value, 107)

    def test_cross_session_chart_is_ignored(self):
        self.ticks.return_value = SimpleNamespace(
            close=120,
            charts=[
                SimpleNamespace(time=time(14, 59), avg=125, momentum=0.2),
            ],
        )
        point = self.monday_review().indexes[0].points[-1]
        self.assertIsNone(point.momentum)
        self.assertIsNone(point.leading_value)
        self.assertEqual(point.amount, 105)

    def test_missing_index_minutes_preserve_close_and_other_cards(self):
        self.overrides["sz399001"] = []
        snapshot = self.monday_review()
        quotes = {quote.symbol: quote for quote in snapshot.indexes}
        self.assertEqual(quotes["sz399001"].points, [])
        self.assertEqual(quotes["sz399001"].price, 105)
        self.assertEqual(len(quotes["sh000001"].points), 240)
        self.assertEqual(snapshot.breadth.up, 21)
        for series in (snapshot.breadth.points, snapshot.turnover.points):
            self.assertEqual(
                [p.time for p in series[118:121]], ["11:29", "11:30", "13:01"]
            )
        self.assertEqual(snapshot.turnover.points[-1].total, 27600)

    def test_incomplete_market_session_does_not_show_previous_day_alone(self):
        self.overrides[MARKET_INDEXES[0]] = self.minutes[:240] + self.minutes[241:]
        snapshot = self.monday_review()
        self.assertEqual(snapshot.breadth.points, [])
        self.assertEqual(snapshot.turnover.points, [])
        self.assertEqual(len(snapshot.indexes[0].points), 240)

    def test_incomplete_previous_session_only_removes_comparison(self):
        self.overrides[MARKET_INDEXES[0]] = self.minutes[1:]
        snapshot = self.monday_review()
        self.assertEqual(snapshot.turnover.points[-1].total, 27600)
        self.assertIsNone(self.turnovers.load(date(2025, 1, 3)))

    def test_missing_board_minute_invalidates_market_totals(self):
        self.overrides[MARKET_INDEXES[2]].pop(260)
        snapshot = self.monday_review()
        self.assertEqual(snapshot.breadth.points, [])
        self.assertEqual(snapshot.turnover.points, [])

    def test_missing_breadth_preserves_turnover(self):
        self.minutes[250].up_count = None
        snapshot = self.monday_review()
        self.assertEqual(snapshot.breadth.points, [])
        self.assertEqual(snapshot.turnover.points[-1].total, 27600)

    def test_missing_funding_archive_falls_back_to_daily_flow(self):
        flow = FlowValues(
            main_net=-120,
            super_large_net=-80,
            large_net=-40,
            medium_net=30,
            small_net=90,
        )
        self.daily_flow.return_value = flow
        snapshot = self.monday_review()
        self.daily_flow.assert_called_once()
        self.assertEqual(snapshot.funding.current, flow)
        self.assertEqual(snapshot.funding.points, [])
        self.assertEqual(snapshot.funding.source, "东方财富")
        self.assertEqual(snapshot.funding.feed.status, "closed")
        self.assertEqual(
            snapshot.funding.feed.as_of,
            datetime.combine(self.monday, time(15), SHANGHAI),
        )

    def test_archived_funding_skips_daily_flow_fallback(self):
        archived = FlowPoint(
            time="15:00",
            main_net=50,
            super_large_net=30,
            large_net=20,
            medium_net=-10,
            small_net=-40,
        )
        with patch("ashboard.sources.review.Minutes.read") as read_minutes:
            read_minutes.return_value.restore.side_effect = lambda snap: (
                snap.funding.points.append(archived)
            )
            snapshot = self.monday_review()
        self.daily_flow.assert_not_called()
        self.assertEqual(snapshot.funding.points, [archived])
