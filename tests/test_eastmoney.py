import gzip
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from http.client import RemoteDisconnected
from io import BytesIO
from threading import Barrier, Lock
from time import sleep
from unittest import TestCase
from unittest.mock import patch
from urllib.error import URLError
from urllib.request import Request

from ashboard import http
from ashboard.calendar import SHANGHAI
from ashboard.http import USER_AGENT
from ashboard.instruments import APAC_SYMBOLS
from ashboard.sources import eastmoney
from ashboard.sources.overseas import read_apac_quote
from tests.metric_samples import expect_lookups


class Response(BytesIO):
    headers = {"Content-Encoding": "gzip"}

    def __init__(self, payload):
        body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        super().__init__(gzip.compress(body))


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
        self.enterContext(patch.object(eastmoney._trends, "cooldown_until", 0))

    def test_index_candles_request_uses_supplied_count(self):
        data = {"rc": 0, "data": {"klines": ["2026-12-14,10,11,12,9"]}}
        with patch("ashboard.http.urlopen", return_value=Response(data)) as fetch:
            rows = eastmoney.read_index_candles("100.N225", 7)
        self.assertIn("&lmt=7&", fetch.call_args.args[0].full_url)
        self.assertEqual([row.close for row in rows or []], [11])

    def test_current_close_and_request(self):
        with patch("ashboard.http.urlopen", return_value=Response(payload())) as fetch:
            chart = read_apac_quote("N225")
        fetch.assert_called_once()
        request = fetch.call_args.args[0]
        self.assertTrue(
            request.full_url.startswith(
                "https://push2.eastmoney.com/webguest/api/qt/stock/trends2/get?"
            )
        )
        self.assertIn("secid=100.N225", request.full_url)
        self.assertIn(",f14&fields2=", request.full_url)
        self.assertEqual(request.get_header("Referer"), "https://quote.eastmoney.com/")
        self.assertEqual(request.get_header("User-agent"), USER_AGENT)
        self.assertEqual(fetch.call_args.kwargs["timeout"], 10)
        self.assertEqual(chart.quote.price, 58744.18)
        self.assertEqual(chart.quote.change, 1179.57)
        self.assertEqual(chart.quote.change_pct, 2.05)
        self.assertEqual([point.time for point in chart.points], ["08:00", "08:35"])
        self.assertEqual(
            chart.quote.feed.as_of, datetime(2026, 12, 14, 8, 35, tzinfo=SHANGHAI)
        )

    def test_hang_seng_tech_secid_and_amount(self):
        data = payload(102, 100)
        data["data"].update(
            code="HSTECH", trends=["2026-12-14 09:31,101,102,103,100,5,18234.00,0"]
        )
        with patch.object(http, "get_json", return_value=data) as fetch:
            chart = read_apac_quote("HZ5017")
        self.assertIn("secid=124.HSTECH", fetch.call_args.args[0])
        self.assertEqual(
            (chart.quote.symbol, chart.quote.price, chart.quote.change_pct),
            ("HZ5017", 102, 2),
        )
        self.assertEqual(chart.points[0].amount, 18234)

    def test_hong_kong_keeps_its_own_afternoon_open_and_close(self):
        data = payload(102, 100)
        data["data"].update(
            code="HSTECH",
            trends=[
                f"2026-12-14 {stamp},0,{price},0,0,0,1,0"
                for stamp, price in [
                    ("09:29", 1),
                    ("12:00", 100),
                    ("12:30", 2),
                    ("13:00", 101),
                    ("16:00", 102),
                    ("16:01", 3),
                ]
            ],
        )
        with patch.object(http, "get_json", return_value=data):
            chart = read_apac_quote("HZ5017")
        self.assertEqual([p.time for p in chart.points], ["12:00", "13:00", "16:00"])
        self.assertEqual(chart.quote.price, 102)
        self.assertEqual(chart.quote.change_pct, 2)

    def test_second_route_succeeds_after_connection_error(self):
        with patch.object(
            http,
            "get_json",
            side_effect=[URLError(ConnectionResetError()), payload()],
        ) as fetch:
            trends = eastmoney.read_trends("100.N225")
        self.assertIsNotNone(trends)
        self.assertEqual(fetch.call_count, 2)
        first, second = (call.args[0] for call in fetch.call_args_list)
        self.assertIn("push2.eastmoney.com/webguest", first)
        self.assertIn("pushguest.eastmoney.com/webguest", second)
        self.assertEqual(eastmoney._trends.cooldown_until, 0)

    def test_previous_session_before_and_after_open(self):
        data = {
            "preClose": 200,
            "decimal": 2,
            "trends": ["2026-12-11 13:30,200,200.01,0,0,0,0,0"],
        }
        with (
            patch.object(http, "get_json", return_value={"rc": 0, "data": data}),
            patch("ashboard.sources.overseas.datetime", wraps=datetime) as clock,
        ):
            for hour, expected in [(8, "closed"), (9, "delayed")]:
                clock.now.return_value = datetime(
                    2026, 12, 14, hour, 27, tzinfo=SHANGHAI
                )
                chart = read_apac_quote("TWII")
                self.assertEqual(chart.quote.feed.state, expected)
                self.assertEqual(chart.quote.change_pct, 0.01)

    def test_invalid_trends_do_not_retry_or_cool_down(self):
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
                self.assertLogs(http.log, "WARNING") as logs,
                patch.object(http, "get_json", return_value=response) as fetch,
            ):
                self.assertIsNone(eastmoney.read_trends("100.KS11"))
                self.assertIn("100.KS11", logs.output[0])
                self.assertIn("invalid response", logs.output[0])
                fetch.assert_called_once()
                self.assertEqual(eastmoney._trends.cooldown_until, 0)

    def test_decode_error_and_disconnect_do_not_cool_down(self):
        with patch.object(
            http, "urlopen", side_effect=[Response(b"{"), RemoteDisconnected("closed")]
        ) as fetch:
            self.assertIsNone(eastmoney.read_trends("100.N225"))
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(eastmoney._trends.cooldown_until, 0)

    def test_shared_cooldown(self):
        error = RemoteDisconnected("closed")
        with (
            patch.object(eastmoney._trends, "cooldown_until", 0),
            patch.object(http, "monotonic", return_value=10) as now,
            patch.object(http, "get_json", side_effect=error) as fetch,
            self.assertLogs(http.log, "WARNING") as logs,
        ):
            read_apac_quote("N225")
            self.assertEqual(fetch.call_count, len(eastmoney.TRENDS_ROUTES))
            now.return_value = 309
            read_apac_quote("KS11")
            read_apac_quote("TWII")
            self.assertEqual(fetch.call_count, len(eastmoney.TRENDS_ROUTES))
            self.assertEqual(read_apac_quote("HZ5017").chart_state, "failed")
            self.assertEqual(fetch.call_count, len(eastmoney.TRENDS_ROUTES))
            now.return_value = 310
            fetch.side_effect = [payload()]
            read_apac_quote("KS11")
            self.assertEqual(fetch.call_count, len(eastmoney.TRENDS_ROUTES) + 1)
            self.assertTrue(
                any(
                    "cooldown=300s" in line and "100.N225" in line
                    for line in logs.output
                )
            )

    def test_all_http_requests_are_serial(self):
        start = Barrier(len(APAC_SYMBOLS))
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
            return Response({"rc": 102})

        def collect(symbol: str):
            start.wait()
            return read_apac_quote(symbol)

        with (
            patch("ashboard.http.urlopen", side_effect=fetch) as http,
            ThreadPoolExecutor(len(APAC_SYMBOLS)) as pool,
        ):
            for chart in pool.map(collect, APAC_SYMBOLS):
                self.assertEqual(chart.chart_state, "failed")
            self.assertEqual(http.call_count, len(APAC_SYMBOLS))
            self.assertEqual(peak, 1)


class MarketFlowTests(TestCase):
    now = datetime(2026, 12, 14, 10, 0, tzinfo=SHANGHAI)
    rows = [
        "2026-12-11 15:00,100,-80,-20,30,70",
        "2026-12-14 09:55,120,-40,-80,20,100",
        "2026-12-14 09:31,-0.3,0.2,0.1,-0.1,-0.2",
    ]

    def setUp(self):
        self.enterContext(patch.object(eastmoney._flow, "cooldown_until", 0))
        self.enterContext(patch.object(eastmoney._trends, "cooldown_until", 0))

    def read(self):
        return eastmoney.read_market_flow(self.now.date(), self.now)

    def test_flow_columns_date_and_latest(self):
        response = Response({"rc": 0, "data": {"klines": self.rows}})
        with patch("ashboard.http.urlopen", return_value=response) as fetch:
            flow = self.read()
        request = fetch.call_args.args[0]
        self.assertIn(
            "fflow/kline/get?lmt=0&klt=1&secid=1.000001&secid2=0.399001",
            request.full_url,
        )
        self.assertEqual(request.get_header("Referer"), eastmoney.REFERER)
        self.assertEqual(request.get_header("User-agent"), USER_AGENT)
        self.assertEqual(fetch.call_args.kwargs["timeout"], 10)
        assert flow and flow.state.current
        self.assertEqual(flow.state.feed.as_of, self.now.replace(hour=9, minute=55))
        self.assertEqual(flow.state.feed.state, "delayed")
        self.assertEqual([p.time for p in flow.points], ["09:31", "09:55"])
        self.assertEqual(
            flow.state.current.model_dump(),
            {
                "main_net": 120,
                "super_large_net": 100,
                "large_net": 20,
                "medium_net": -80,
                "small_net": -40,
            },
        )
        for point in flow.points:
            self.assertAlmostEqual(
                point.market.main_net,
                point.market.large_net + point.market.super_large_net,
            )

    def test_flow_coalesces_the_lunch_alias_and_ignores_recess(self):
        now = self.now.replace(hour=13, minute=1)
        rows = [
            f"2026-12-14 {stamp},{value},0,0,0,{value}"
            for stamp, value in [("11:30", 1), ("12:01", 2), ("13:00", 3), ("13:01", 4)]
        ]
        with patch.object(
            http, "get_json", return_value={"rc": 0, "data": {"klines": rows}}
        ):
            flow = eastmoney.read_market_flow(now.date(), now)
        assert flow
        self.assertEqual(
            [(p.time, p.market.main_net) for p in flow.points],
            [("11:30", 3), ("13:01", 4)],
        )

    def test_future_flow_does_not_supersede_the_current_minute(self):
        rows = [
            *self.rows,
            "2026-12-14 10:01,100,-80,-20,30,70",
            "2026-12-14 10:08,100,-80,-20,30,70",
        ]
        with patch.object(
            http, "get_json", return_value={"rc": 0, "data": {"klines": rows}}
        ):
            flow = self.read()
        assert flow
        self.assertEqual([p.time for p in flow.points], ["09:31", "09:55", "10:01"])

    def test_flow_fallback_and_empty_session(self):
        with patch.object(
            http,
            "get_json",
            side_effect=[
                RemoteDisconnected("closed"),
                {"rc": 0, "data": {"klines": self.rows[:1]}},
            ],
        ) as fetch:
            flow = self.read()
        assert flow is not None
        self.assertEqual(flow.points, [])
        self.assertIsNone(flow.state.current)
        first, second = (call.args[0] for call in fetch.call_args_list)
        self.assertIn("push2.eastmoney.com", first)
        self.assertEqual(second, first.replace("push2.", "pushguest."))
        self.assertEqual(eastmoney._flow.cooldown_until, 0)

    def test_flow_retries_undecodable_responses(self):
        for body in (b"<html>", b"\xff"):
            with self.subTest(body=body):
                good = Response({"rc": 0, "data": {"klines": self.rows}})
                with patch.object(http, "urlopen", side_effect=[Response(body), good]):
                    self.assertIsNotNone(self.read())
                self.assertEqual(eastmoney._flow.cooldown_until, 0)

    def test_flow_invalid_payload_does_not_retry_or_cool_down(self):
        for result in [
            {"rc": 102},
            {"rc": 0, "data": None},
            {"rc": 0, "data": {"klines": ["bad"]}},
            {"rc": 0, "data": {"klines": ["2026-12-14 09:31,nan,2,3,4,5"]}},
            {
                "rc": 0,
                "data": {
                    "klines": [
                        "2026-12-14 09:31,9000000000.01,2,3,4000000000,5000000000"
                    ]
                },
            },
            {"rc": 0, "data": {"klines": ["2026-12-14 09:31,1,2,3,4,5"]}},
        ]:
            with (
                self.subTest(result=result),
                self.assertLogs(http.log, "WARNING") as logs,
                patch.object(http, "get_json", return_value=result) as fetch,
            ):
                self.assertIsNone(self.read())
                self.assertIn("东方财富大盘资金", logs.output[0])
                self.assertIn("2026-12-14", logs.output[0])
                fetch.assert_called_once()
                self.assertEqual(eastmoney._flow.cooldown_until, 0)

    def test_flow_cooldown_is_independent(self):
        with (
            patch.object(http, "monotonic", return_value=10) as clock,
            patch.object(
                http,
                "get_json",
                side_effect=[
                    OSError(),
                    EOFError(),
                    {"rc": 0, "data": {"klines": self.rows}},
                ],
            ) as fetch,
            self.assertLogs(http.log, "WARNING"),
        ):
            self.assertIsNone(self.read())
            self.assertEqual(eastmoney._trends.cooldown_until, 0)
            clock.return_value = 309
            self.assertIsNone(self.read())
            self.assertEqual(fetch.call_count, 2)
            clock.return_value = 310
            self.assertIsNotNone(self.read())
            self.assertEqual(fetch.call_count, 3)

    def test_flow_requests_are_serial(self):
        start = Barrier(3)
        guard = Lock()

        def fetch(*args, **kwargs):
            self.assertTrue(guard.acquire(blocking=False))
            sleep(0.01)
            guard.release()
            return {"rc": 0, "data": {"klines": self.rows}}

        def collect(_):
            start.wait()
            return self.read()

        with (
            patch.object(http, "get_json", side_effect=fetch),
            ThreadPoolExecutor(3) as pool,
        ):
            self.assertTrue(all(pool.map(collect, range(3))))


class DailyMarketFlowTests(TestCase):
    rows = [
        "2026-12-11,100,-80,-20,30,70",
        "2026-12-14,-120,90,30,-40,-80",
    ]

    def setUp(self):
        self.enterContext(patch.object(eastmoney._daily_flow, "cooldown_until", 0))
        self.enterContext(patch.object(eastmoney._flow, "cooldown_until", 0))
        self.enterContext(patch.object(eastmoney._trends, "cooldown_until", 0))
        self.enterContext(patch.dict(eastmoney._daily_flow_cache, {}, clear=True))

    def test_daily_flow_caches_settled_days_and_skips_intraday_today(self):
        expect_lookups(self, "daily_flow", memory=1, load=2)
        morning = datetime(2026, 12, 14, 10, 30, tzinfo=SHANGHAI)
        closed = datetime(2026, 12, 14, 15, 5, tzinfo=SHANGHAI)
        with patch.object(
            http,
            "get_json",
            return_value={"rc": 0, "data": {"klines": self.rows}},
        ) as fetch:
            friday = eastmoney.read_daily_market_flow(date(2026, 12, 11), morning)
            assert friday is not None
            self.assertEqual(friday.main_net, 100)
            self.assertEqual(friday.super_large_net, 70)
            self.assertIn(
                "push2his.eastmoney.com/api/qt/stock/fflow/daykline/get?lmt=60&klt=101",
                fetch.call_args.args[0],
            )
            # Reusing the cached day makes no extra request.
            self.assertEqual(
                eastmoney.read_daily_market_flow(date(2026, 12, 11), morning), friday
            )
            self.assertEqual(fetch.call_count, 1)
            # Unsettled today was not cached during trading hours, so after close it fetches once.
            monday = eastmoney.read_daily_market_flow(date(2026, 12, 14), closed)
            assert monday is not None
            self.assertEqual(monday.main_net, -120)
            self.assertEqual(fetch.call_count, 2)

    def test_daily_flow_fallback_and_independent_cooldown(self):
        now = datetime(2026, 12, 14, 16, 0, tzinfo=SHANGHAI)
        with patch.object(
            http,
            "get_json",
            side_effect=[
                RemoteDisconnected("closed"),
                {"rc": 0, "data": {"klines": self.rows}},
            ],
        ) as fetch:
            flow = eastmoney.read_daily_market_flow(date(2026, 12, 11), now)
        assert flow is not None
        self.assertEqual(flow.main_net, 100)
        first, second = (call.args[0] for call in fetch.call_args_list)
        self.assertIn("https://push2his.eastmoney.com/", first)
        self.assertIn("https://33.push2his.eastmoney.com/", second)
        self.assertEqual(eastmoney._daily_flow.cooldown_until, 0)

        eastmoney._daily_flow_cache.clear()
        with (
            patch.object(http, "monotonic", return_value=10) as clock,
            patch.object(
                http,
                "get_json",
                side_effect=[
                    OSError(),
                    EOFError(),
                    {"rc": 0, "data": {"klines": self.rows}},
                ],
            ) as fetch,
            self.assertLogs(http.log, "WARNING"),
        ):
            self.assertIsNone(eastmoney.read_daily_market_flow(date(2026, 12, 11), now))
            self.assertEqual(eastmoney._flow.cooldown_until, 0)
            self.assertEqual(eastmoney._trends.cooldown_until, 0)
            clock.return_value = 309
            self.assertIsNone(eastmoney.read_daily_market_flow(date(2026, 12, 11), now))
            self.assertEqual(fetch.call_count, 2)
            clock.return_value = 310
            self.assertIsNotNone(
                eastmoney.read_daily_market_flow(date(2026, 12, 11), now)
            )
            self.assertEqual(fetch.call_count, 3)
