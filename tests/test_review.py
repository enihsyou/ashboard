import unittest
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from eltdx.models.kline import KlineBar

from ashboard.calendar import SHANGHAI
from ashboard.history import DaySeriesLog
from ashboard.models import (
    FlowPoint,
    FlowValues,
    FundingSeries,
    IndexPricePoint,
    IndexPriceSeries,
    MarketState,
    TurnoverSeries,
)
from ashboard.sources.minute_bars import REVIEW_DAYS
from ashboard.sources.review import closed_days, review
from ashboard.sources.totals import MARKET_INDEXES
from tests.market_fixtures import market_flow
from tests.metric_samples import expect_upstream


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
                open=row.close - 1,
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
        self.archive = DaySeriesLog(None)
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

    def monday_review(self) -> MarketState:
        snapshot = review(self.monday, self.archive)
        assert snapshot is not None
        state, series = snapshot
        self.prices = [
            row for row in series.rows.values() if isinstance(row, IndexPriceSeries)
        ]
        self.breadth = series.breadth
        turn = series.rows["turnover"]
        assert isinstance(turn, TurnoverSeries)
        self.turnover = turn.points
        flow = series.rows.get("funding")
        self.flow = flow.points if isinstance(flow, FundingSeries) else []
        return state

    def test_trade_leading_fills_only_missing_minutes_and_checks_date(self):
        expect_upstream(self, "tdx_trades", "review", success=8)
        self.ticks.return_value = SimpleNamespace(
            close=105, charts=[SimpleNamespace(time=time(14, 57), avg=109, momentum=0)]
        )
        page = self.trades.return_value
        page.ticks = [
            SimpleNamespace(time_minutes=897, order_count=108100, price=104),
            SimpleNamespace(time_minutes=900, order_count=108250, price=105),
        ]
        self.monday_review()
        points = self.prices[0].points
        self.assertEqual([p.leading_value for p in points[-3:]], [109, 108.1, 108.25])
        page.trading_date = date(2025, 1, 3)
        self.monday_review()
        self.assertIsNone(self.prices[0].points[-1].leading_value)

    def test_monday_uses_friday_and_filters_newer_minutes(self):
        self.assertIsNone(review(date(2025, 1, 5), self.archive))
        snapshot = self.monday_review()
        self.assertEqual(snapshot.trade_date, date(2025, 1, 6))
        self.assertEqual(len(snapshot.quotes), 4)
        self.assertEqual(snapshot.quotes["sh000001"].change_pct, 5)
        self.assertEqual(self.prices[0].points[-1].price, 105)
        self.assertEqual(
            self.prices[0].points[0].model_dump(),
            {"time": "09:30", "price": 104, "high": 104, "low": 104},
        )
        self.assertEqual(self.prices[0].points[1].amount, 105)
        self.assertNotIn("limits", snapshot.breadth.model_dump())
        assert snapshot.breadth.movers is not None
        self.assertEqual(snapshot.breadth.movers.up, 21)
        for series in (self.breadth, self.turnover):
            self.assertEqual(
                [p.time for p in series[118:121]], ["11:29", "11:30", "13:01"]
            )
        self.assertEqual(self.turnover[-1].total, 27600)
        self.assertEqual(snapshot.previous_trade_date, date(2025, 1, 3))
        friday = self.archive.turnover(date(2025, 1, 3))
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
        self.monday_review()
        points = {p.time: p for p in self.prices[0].points}
        labels = list(points)
        lunch = labels.index("11:30")
        self.assertEqual(labels[lunch - 1 : lunch + 2], ["11:29", "11:30", "13:01"])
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
        with patch.object(self.archive, "read", wraps=self.archive.read) as read:
            self.monday_review()
        read.assert_called_once_with(self.monday)
        for chart in self.prices:
            point = next(p for p in chart.points if p.time == "11:30")
            self.assertEqual(point.leading_value, int(chart.symbol[2:]))
            self.assertEqual(point.momentum, -int(chart.symbol[2:]))

    def test_archive_zeros_do_not_erase_saved_momentum(self):
        self.ticks.return_value = SimpleNamespace(
            close=105,
            charts=[
                SimpleNamespace(time=time(14, 58), avg=106, momentum=0),
                SimpleNamespace(time=time(14, 59), avg=107, momentum=0),
            ],
        )
        self.archive.append(
            [
                IndexPriceSeries(
                    symbol="sz399006",
                    trade_date=self.monday,
                    points=[
                        IndexPricePoint(
                            time="14:59", price=105, high=105, low=105, momentum=0.15
                        )
                    ],
                )
            ]
        )
        self.monday_review()
        indexes = self.prices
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
        self.monday_review()
        point = self.prices[0].points[-1]
        self.assertIsNone(point.momentum)
        self.assertIsNone(point.leading_value)
        self.assertEqual(point.amount, 105)

    def test_missing_index_minutes_preserve_close_and_other_cards(self):
        self.overrides["sz399001"] = []
        snapshot = self.monday_review()
        quotes = {quote.symbol: quote for quote in self.prices}
        self.assertEqual(quotes["sz399001"].points, [])
        self.assertEqual(snapshot.quotes["sz399001"].price, 105)
        self.assertEqual(len(quotes["sh000001"].points), 241)
        assert snapshot.breadth.movers is not None
        self.assertEqual(snapshot.breadth.movers.up, 21)
        for series in (self.breadth, self.turnover):
            self.assertEqual(
                [p.time for p in series[118:121]], ["11:29", "11:30", "13:01"]
            )
        self.assertEqual(self.turnover[-1].total, 27600)

    def test_incomplete_market_session_does_not_show_previous_day_alone(self):
        self.overrides[MARKET_INDEXES[0]] = self.minutes[:240] + self.minutes[241:]
        self.monday_review()
        self.assertEqual(self.breadth, [])
        self.assertEqual(self.turnover, [])
        self.assertEqual(len(self.prices[0].points), 241)

    def test_incomplete_previous_session_only_removes_comparison(self):
        self.overrides[MARKET_INDEXES[0]] = self.minutes[1:]
        self.monday_review()
        self.assertEqual(self.turnover[-1].total, 27600)
        self.assertIsNone(self.archive.turnover(date(2025, 1, 3)))

    def test_missing_board_minute_invalidates_market_totals(self):
        self.overrides[MARKET_INDEXES[2]].pop(260)
        self.monday_review()
        self.assertEqual(self.breadth, [])
        self.assertEqual(self.turnover, [])

    def test_missing_breadth_preserves_turnover(self):
        self.minutes[250].up_count = None
        self.monday_review()
        self.assertEqual(self.breadth, [])
        self.assertEqual(self.turnover[-1].total, 27600)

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
        self.assertEqual(self.flow, [])
        self.assertEqual(snapshot.funding.feed.state, "closed")
        self.assertEqual(
            snapshot.funding.feed.as_of,
            datetime.combine(self.monday, time(15), SHANGHAI),
        )

    def test_only_missing_close_uses_daily_flow_without_rewriting_minutes(self):
        morning = FlowPoint(time="11:30", market=market_flow(50))
        self.archive.append([FundingSeries(trade_date=self.monday, points=[morning])])
        self.daily_flow.return_value = market_flow(-120)
        snapshot = self.monday_review()
        self.assertEqual(snapshot.funding.current, self.daily_flow.return_value)
        self.assertEqual(
            snapshot.funding.feed.as_of,
            datetime.combine(self.monday, time(15), SHANGHAI),
        )
        self.assertEqual(self.flow, [morning])

        self.daily_flow.assert_called_once()
        self.daily_flow.reset_mock()
        archived = FlowPoint(time="15:00", market=market_flow(25), hs300_net=10)
        self.archive.append([FundingSeries(trade_date=self.monday, points=[archived])])
        self.assertEqual(self.monday_review().funding.current, market_flow(25))
        self.daily_flow.assert_not_called()
        self.assertEqual(self.flow, [morning, archived])

    def test_partial_archive_cannot_supply_a_missing_close(self):
        morning = FlowPoint(time="11:30", market=market_flow(50))
        self.archive.append([FundingSeries(trade_date=self.monday, points=[morning])])
        self.assertIsNone(self.monday_review().funding.current)
        self.assertEqual(self.flow, [morning])

    def test_archived_close_skips_daily_flow(self):
        archived = FlowPoint(
            time="15:00",
            market=FlowValues(
                main_net=50,
                super_large_net=30,
                large_net=20,
                medium_net=-10,
                small_net=-40,
            ),
        )
        self.archive.append([FundingSeries(trade_date=self.monday, points=[archived])])
        snapshot = self.monday_review()
        self.daily_flow.assert_not_called()
        self.assertEqual(self.flow, [archived])
        self.assertEqual(snapshot.funding.current, archived.market)
