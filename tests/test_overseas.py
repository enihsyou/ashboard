from datetime import datetime
from unittest import TestCase
from unittest.mock import patch

from ashboard.api.charts import meta
from ashboard.calendar import SHANGHAI, market_schedule, session_changes
from ashboard.sources.eastmoney import Trends
from ashboard.sources.overseas import read_apac_quote


class OverseasTests(TestCase):
    def setUp(self) -> None:
        clock = self.enterContext(
            patch("ashboard.sources.overseas.datetime", wraps=datetime)
        )
        clock.now.return_value = datetime(2026, 12, 11, 10, 0, tzinfo=SHANGHAI)
        self.primary = self.enterContext(
            patch("ashboard.sources.eastmoney.read_trends", return_value=None)
        )

    def test_periods_are_dated_and_bad_metadata_does_not_discard_prices(self):
        self.enterContext(patch("ashboard.calendar.observed", {}))
        today = datetime(2026, 12, 11, 10, tzinfo=SHANGHAI)
        early = [{"b": 202612110800, "e": 202612111000}]
        self.primary.return_value = Trends(
            100, [(today.replace(day=10), 102)], periods=early
        )
        read_apac_quote("KS11")
        self.assertNotIn("KR", session_changes(today.date()))
        self.primary.return_value = Trends(
            100, [(today, 102)], periods=[{"b": 202612100800, "e": 202612101000}]
        )
        with self.assertLogs("ashboard.sources.overseas", "WARNING"):
            self.assertEqual(read_apac_quote("KS11").price, 102)
        self.assertTrue(market_schedule("KS11", today)[0])
        self.primary.return_value = Trends(100, [(today, 102)], periods=early)
        self.assertEqual(read_apac_quote("KS11").feed.state, "closed")
        self.assertFalse(market_schedule("KS11", today)[0])
        self.assertEqual(session_changes(today.date())["KR"].sessions, [(480, 600)])
        self.assertTrue(market_schedule("KS11", today.replace(day=14))[0])

    def test_eastmoney_live_without_fallback(self) -> None:
        stamp = datetime(2026, 12, 11, 10, 0, tzinfo=SHANGHAI)
        self.primary.return_value = Trends(100, [(stamp, 102)])
        with patch("ashboard.sources.overseas.get_json") as fallback:
            for symbol in ("N225", "KS11", "TWII"):
                quote = read_apac_quote(symbol)
                self.assertEqual(quote.feed.scope, "东方财富")
                self.assertEqual(quote.feed.state, "live")
                self.assertEqual(quote.price, 102)
            fallback.assert_not_called()

    def test_nikkei_keeps_session_endpoints_and_latest_day(self) -> None:
        data = {
            "lastClosePrice": "100",
            "priceInfos": [
                {"localDateTime": stamp, "currentPrice": price}
                for stamp, price in [
                    ("20261210150000", 100),
                    ("20261211123000", 104),
                    ("20261211113000", 101),
                    ("20261211120000", 102),
                    ("20261211123000", 105),
                    ("20261211123100", "-"),
                ]
            ],
        }
        with patch("ashboard.sources.overseas.get_json", return_value=data):
            quote = read_apac_quote("N225")
        self.assertEqual(quote.feed.scope, "NAVER 证券")
        self.assertEqual(quote.feed.state, "delayed")
        self.assertEqual(meta().sessions["JP"], [(480, 630), (690, 870)])
        self.assertEqual(
            [(p.time, p.price) for p in quote.points], [("10:30", 101), ("11:30", 105)]
        )
        self.assertEqual(quote.change, 5)

    def test_primary_also_filters_out_of_session_rows_before_pricing(self):
        day = datetime(2026, 12, 11, tzinfo=SHANGHAI)
        for symbol, end in (("N225", (14, 30)), ("KS11", (14, 30)), ("TWII", (13, 30))):
            close = day.replace(hour=end[0], minute=end[1])
            self.primary.return_value = Trends(
                100, [(day, 999), (close, 102), (day.replace(hour=16), 888)]
            )
            quote = read_apac_quote(symbol)
            self.assertEqual([p.price for p in quote.points], [102])
            self.assertEqual(quote.feed.as_of, close)
            self.assertEqual(quote.change_pct, 2)

    def test_kospi_has_no_lunch_break(self) -> None:
        data = {
            "priceInfos": [{"localDateTime": "20261211110000", "currentPrice": 102}]
        }
        with patch("ashboard.sources.overseas.get_json", return_value=data):
            quote = read_apac_quote("KS11")
        self.assertEqual(quote.feed.scope, "NAVER 证券")
        self.assertEqual(quote.feed.state, "delayed")
        self.assertEqual(quote.points[0].time, "10:00")
        self.assertEqual(meta().sessions["KR"], [(480, 870)])

    def test_twse_milliseconds_and_previous_close(self) -> None:
        stamp = datetime(2026, 12, 11, 10, 0, tzinfo=SHANGHAI)
        data = {
            "rtcode": "0000",
            "ch": "t00.tw",
            "infoArray": [{"y": "200"}],
            "ohlcArray": [{"t": int(stamp.timestamp() * 1000), "c": "201"}],
        }
        with patch("ashboard.sources.overseas.get_json", return_value=data):
            quote = read_apac_quote("TWII")
        self.assertEqual(quote.feed.scope, "台湾证交所 MIS")
        self.assertEqual(quote.feed.state, "delayed")
        self.assertEqual(quote.points[0].time, "10:00")
        self.assertEqual(quote.change, 1)
        self.assertEqual(meta().sessions["TW"], [(540, 810)])

    def test_empty_data_and_bad_response_are_distinct(self) -> None:
        with patch(
            "ashboard.sources.overseas.get_json", return_value={"priceInfos": []}
        ):
            self.assertEqual(read_apac_quote("KS11").chart_state, "ready")
        with (
            patch("ashboard.sources.overseas.get_json", return_value={}),
            self.assertLogs("ashboard.sources.overseas"),
        ):
            for symbol in ("KS11", "TWII"):
                self.assertEqual(read_apac_quote(symbol).chart_state, "failed")
