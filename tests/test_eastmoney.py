import gzip
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from http.client import RemoteDisconnected
from io import BytesIO
from threading import Barrier, Lock
from time import sleep
from unittest import TestCase
from unittest.mock import patch
from urllib.error import URLError
from urllib.request import Request

from ashboard.http import USER_AGENT
from ashboard.schedule import SHANGHAI
from ashboard.sources import eastmoney
from ashboard.sources.overseas import APAC_SYMBOLS, read_apac_quote


class Response(BytesIO):
    headers = {"Content-Encoding": "gzip"}

    def __init__(self, payload):
        super().__init__(gzip.compress(json.dumps(payload).encode()))


def payload(price: float = 58744.18, previous: float = 57564.61) -> dict:
    return {
        "rc": 0,
        "data": {
            "preClose": previous,
            "decimal": 2,
            "trends": [
                "2026-12-14 08:00,58118.90,58118.90,0,0,0,0,0",
                f"2026-12-14 08:35,58118.90,{price},0,0,0,0,0",
                "2026-12-14 08:36,1,0,0,0,0,0,0",
                "2026-12-14 08:37,1,-1,0,0,0,0,0",
            ],
        },
    }


class EastmoneyTests(TestCase):
    def setUp(self) -> None:
        self.enterContext(patch.object(eastmoney, "_cooldown_until", 0))

    def test_current_close_and_request(self):
        with patch("ashboard.http.urlopen", return_value=Response(payload())) as fetch:
            quote = read_apac_quote("N225")
        fetch.assert_called_once()
        request = fetch.call_args.args[0]
        self.assertTrue(
            request.full_url.startswith(
                "https://push2.eastmoney.com/webguest/api/qt/stock/trends2/get?"
            )
        )
        self.assertIn("secid=100.N225", request.full_url)
        self.assertEqual(request.get_header("Referer"), "https://quote.eastmoney.com/")
        self.assertEqual(request.get_header("User-agent"), USER_AGENT)
        self.assertEqual(fetch.call_args.kwargs["timeout"], 10)
        self.assertEqual(quote.price, 58744.18)
        self.assertEqual(quote.change, 1179.57)
        self.assertEqual(quote.change_pct, 2.05)
        self.assertEqual([point.time for point in quote.points], ["08:00", "08:35"])
        self.assertEqual(
            quote.feed.as_of, datetime(2026, 12, 14, 8, 35, tzinfo=SHANGHAI)
        )

    def test_second_route_succeeds_after_connection_error(self):
        with patch.object(
            eastmoney,
            "get_json",
            side_effect=[URLError(ConnectionResetError()), payload()],
        ) as fetch:
            trends = eastmoney.read_trends("N225")
        self.assertIsNotNone(trends)
        self.assertEqual(fetch.call_count, 2)
        first, second = (call.args[0] for call in fetch.call_args_list)
        self.assertIn("push2.eastmoney.com/webguest", first)
        self.assertIn("pushguest.eastmoney.com/webguest", second)
        self.assertEqual(eastmoney._cooldown_until, 0)

    def test_previous_session_before_and_after_open(self):
        data = {
            "preClose": 200,
            "decimal": 2,
            "trends": ["2026-12-11 13:30,200,200.01,0,0,0,0,0"],
        }
        with (
            patch.object(eastmoney, "get_json", return_value={"rc": 0, "data": data}),
            patch("ashboard.sources.overseas.datetime", wraps=datetime) as clock,
        ):
            for hour, expected in [(8, "closed"), (9, "delayed")]:
                clock.now.return_value = datetime(
                    2026, 12, 14, hour, 27, tzinfo=SHANGHAI
                )
                quote = read_apac_quote("TWII")
                self.assertEqual(quote.feed.status, expected)
                self.assertEqual(quote.change_pct, 0.01)

    def test_bad_responses_do_not_trigger_cooldown(self):
        bad = [
            {"rc": 100},
            {"rc": 102},
            {"rc": 0, "data": None},
            {"rc": 0, "data": {"preClose": 1, "decimal": 2, "trends": ["bad"]}},
            {
                "rc": 0,
                "data": {
                    "preClose": 1,
                    "decimal": 2,
                    "trends": ["2026-12-14 08:01,1,0"],
                },
            },
        ]
        for response in bad:
            with (
                self.subTest(response=response),
                patch.object(eastmoney, "get_json", return_value=response) as fetch,
            ):
                self.assertIsNone(eastmoney.read_trends("KS11"))
                self.assertEqual(fetch.call_count, len(eastmoney.TRENDS_ROUTES))
                self.assertEqual(eastmoney._cooldown_until, 0)

    def test_shared_cooldown(self):
        error = RemoteDisconnected("closed")
        with (
            patch.object(eastmoney, "_cooldown_until", 0),
            patch.object(eastmoney, "monotonic", return_value=10) as now,
            patch.object(eastmoney, "get_json", side_effect=error) as fetch,
            patch(
                "ashboard.sources.overseas.get_json",
                return_value={"priceInfos": [], "rtcode": "0001"},
            ) as fallback,
            self.assertLogs(eastmoney.log, "WARNING") as logs,
        ):
            read_apac_quote("N225")
            self.assertEqual(fetch.call_count, len(eastmoney.TRENDS_ROUTES))
            now.return_value = 309
            read_apac_quote("KS11")
            read_apac_quote("TWII")
            self.assertEqual(fetch.call_count, len(eastmoney.TRENDS_ROUTES))
            self.assertEqual(fallback.call_count, 3)
            now.return_value = 310
            fetch.side_effect = [payload()]
            read_apac_quote("KS11")
            self.assertEqual(fetch.call_count, len(eastmoney.TRENDS_ROUTES) + 1)
            self.assertEqual(len(logs.records), 2)

    def test_all_http_requests_are_serial(self):
        start = Barrier(3)
        guard = Lock()
        active = peak = 0

        def fetch(request: Request, timeout: int):
            nonlocal active, peak
            with guard:
                active += 1
                peak = max(peak, active)
            sleep(0.01)
            with guard:
                active -= 1
            return Response({"rc": 102, "priceInfos": [], "rtcode": "0001"})

        def collect(symbol: str):
            start.wait()
            return read_apac_quote(symbol)

        with (
            patch("ashboard.http.urlopen", side_effect=fetch) as http,
            ThreadPoolExecutor(3) as pool,
        ):
            list(pool.map(collect, APAC_SYMBOLS))
            calls_per_symbol = len(eastmoney.TRENDS_ROUTES) + 1
            self.assertEqual(http.call_count, calls_per_symbol * len(APAC_SYMBOLS))
            self.assertEqual(peak, 1)
