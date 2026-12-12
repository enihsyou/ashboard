from datetime import datetime
from unittest import TestCase
from unittest.mock import patch

from ashboard.schedule import SHANGHAI
from ashboard.sources.overseas import read_apac_quote


class OverseasTests(TestCase):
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
        with patch("ashboard.sources.overseas._get_json", return_value=data):
            quote = read_apac_quote("N225")
        self.assertEqual(quote.sessions, [(480, 630), (690, 870)])
        self.assertEqual(
            [(p.time, p.price) for p in quote.points], [("10:30", 101), ("11:30", 105)]
        )
        self.assertEqual(quote.change, 5)

    def test_kospi_has_no_lunch_break(self) -> None:
        data = {
            "priceInfos": [{"localDateTime": "20261211120000", "currentPrice": 102}]
        }
        with patch("ashboard.sources.overseas._get_json", return_value=data):
            quote = read_apac_quote("KS11")
        self.assertEqual(quote.points[0].time, "11:00")
        self.assertEqual(quote.sessions, [(480, 870)])

    def test_twse_milliseconds_and_previous_close(self) -> None:
        stamp = datetime(2026, 12, 11, 13, 30, tzinfo=SHANGHAI)
        data = {
            "rtcode": "0000",
            "ch": "t00.tw",
            "infoArray": [{"y": "200"}],
            "ohlcArray": [{"t": int(stamp.timestamp() * 1000), "c": "201"}],
        }
        with patch("ashboard.sources.overseas._get_json", return_value=data):
            quote = read_apac_quote("TWII")
        self.assertEqual(quote.points[0].time, "13:30")
        self.assertEqual(quote.change, 1)
        self.assertEqual(quote.sessions, [(540, 810)])

    def test_empty_data_and_bad_response_are_distinct(self) -> None:
        with patch(
            "ashboard.sources.overseas._get_json", return_value={"priceInfos": []}
        ):
            self.assertEqual(read_apac_quote("KS11").chart_state, "ready")
        with (
            patch("ashboard.sources.overseas._get_json", return_value={}),
            self.assertLogs("ashboard.sources.overseas"),
        ):
            for symbol in ("KS11", "TWII"):
                self.assertEqual(read_apac_quote(symbol).chart_state, "failed")
