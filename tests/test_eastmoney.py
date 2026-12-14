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


class EastmoneyTests(TestCase):
    def test_current_close_and_request(self):
        data = {
            "preClose": 57564.61,
            "decimal": 2,
            "trends": [
                "2026-12-14 08:00,58118.90,58118.90,0,0,0,0,0",
                "2026-12-14 08:35,58118.90,58744.18,0,0,0,0,0",
                "2026-12-14 08:36,1,0,0,0,0,0,0",
                "2026-12-14 08:37,1,-1,0,0,0,0,0",
            ],
        }
        with patch(
            "ashboard.http.urlopen", return_value=Response({"rc": 0, "data": data})
        ) as fetch:
            quote = read_apac_quote("N225")
        fetch.assert_called_once()
        request = fetch.call_args.args[0]
        self.assertIn("/stock/trends2/get?", request.full_url)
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
        responses = [{"rc": 100}, {"rc": 102}, {"rc": 0, "data": None}]
        for line in ["bad", "2026-12-14 08:01,1,0"]:
            responses.append(
                {"rc": 0, "data": {"preClose": 1, "decimal": 2, "trends": [line]}}
            )
        with patch.object(eastmoney, "get_json", side_effect=responses) as fetch:
            for _ in responses:
                self.assertIsNone(eastmoney.read_trends("KS11"))
            self.assertEqual(fetch.call_count, len(responses))

    def test_shared_cooldown(self):
        for error in [
            RemoteDisconnected("closed"),
            URLError(ConnectionResetError()),
            EOFError(),
            TimeoutError(),
        ]:
            with (
                self.subTest(error=error),
                patch.object(eastmoney, "_cooldown_until", 0),
                patch.object(eastmoney, "monotonic", return_value=10) as now,
                patch.object(
                    eastmoney, "get_json", side_effect=[error, {"rc": 102}]
                ) as fetch,
                patch(
                    "ashboard.sources.overseas.get_json",
                    return_value={"priceInfos": [], "rtcode": "0001"},
                ) as fallback,
                self.assertLogs(eastmoney.log, "WARNING") as logs,
            ):
                read_apac_quote("N225")
                now.return_value = 309
                read_apac_quote("KS11")
                read_apac_quote("TWII")
                self.assertEqual(fetch.call_count, 1)
                now.return_value = 310
                read_apac_quote("KS11")
                self.assertEqual(fetch.call_count, 2)
                self.assertEqual(fallback.call_count, 4)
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
            self.assertEqual(http.call_count, 6)
            self.assertEqual(peak, 1)
