import asyncio
import json
import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import patch

from eltdx import TdxClient
from fastapi import HTTPException, Response

from ashboard import intraday
from ashboard.api import charts as api
from ashboard.app import app, events
from ashboard.cache_utils import SingleFlightCache
from ashboard.calendar import SHANGHAI
from ashboard.constants import QUOTE_DELAY
from ashboard.history import DaySeriesLog
from ashboard.instruments import INDEXES
from ashboard.models import (
    BreadthPoint,
    EtfSeries,
    Feed,
    FlowPoint,
    Funding,
    IndexRead,
    Observation,
    PricePoint,
    PriceSeries,
    Turnover,
    TurnoverPoint,
)
from ashboard.service import MarketService


class SeriesTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.service = MarketService(api.source, "test")
        self.enterContext(patch.object(api, "market", self.service))
        self.enterContext(patch.object(api, "archive", DaySeriesLog(None)))
        self.enterContext(patch("ashboard.app.market", self.service))
        now = datetime(2026, 12, 11, 10, 0, tzinfo=SHANGHAI)
        self.day = now.date()
        self.chart = IndexRead(
            symbol="sh000001",
            name="上证指数",
            market="沪",
            currency="CNY",
            previous_close=3000,
            chart_feed=Feed(as_of=now),
            chart_state="ready",
            points=[
                PricePoint(time="10:00", price=3010, leading_value=3009),
                PricePoint(time="10:01", price=3012),
            ],
        )
        await self.service._publish(
            Observation(
                trade_date=self.day,
                charts=[self.chart, self.chart.model_copy(update={"symbol": "HZ5017"})],
                breadth_points=[BreadthPoint(time="10:00", up=10, down=12)],
                funding=Funding(points=[FlowPoint(time="10:00", main_net=42)]),
                turnover=Turnover(
                    points=[TurnoverPoint(time="10:00", minute=5, total=100)]
                ),
            )
        )

    async def test_state_is_scalar_and_typed_series_are_batched(self):
        stream = events()
        self.addAsyncCleanup(stream.aclose)
        await anext(stream)
        raw = (await anext(stream)).raw_data or ""
        self.assertNotIn('"points"', raw)
        self.assertEqual(json.loads(raw)["trade_date"], self.day.isoformat())
        self.assertEqual(self.service.snapshot.trade_date, self.day)
        keys = "sh000001,HZ5017,breadth,turnover,funding"
        lines = await api.series(keys, self.day, Response())
        self.assertEqual(list(lines), keys.split(","))
        self.assertEqual(lines["HZ5017"].points, self.chart.points)
        self.assertEqual(
            [line.kind for line in lines.values()],
            ["price", "price", "breadth", "turnover", "funding"],
        )
        self.assertNotIn("sessions", raw)

    async def test_revised_prefix_rejects_cursor_and_increments_only_changed_line(self):
        key = self.chart.symbol
        store = self.service.series
        first = store.delta(key, self.day)
        assert first and first.cursor
        await self.service._publish(
            Observation(charts=[self.chart.model_copy(deep=True)])
        )
        self.assertEqual(self.service.revision, 1)
        changed = self.chart.model_copy(deep=True)
        changed.points[-1].price = 3013
        changed.points.append(PricePoint(time="10:02", price=3015))
        await self.service._publish(Observation(charts=[changed]))
        delta = store.delta(key, self.day, first.cursor)
        assert delta
        self.assertEqual(delta.replace_from, 1)
        self.assertEqual(delta.points, changed.points[1:])
        corrected = changed.model_copy(deep=True)
        corrected.points[0].leading_value = 3011
        await self.service._publish(Observation(charts=[corrected]))
        full = store.delta(key, self.day, delta.cursor)
        assert full
        self.assertIsNone(full.replace_from)
        self.assertEqual(full.points, corrected.points)
        patch = self.service.engine.since(1)
        self.assertEqual(list(patch.get("charts", {})), [key])
        self.assertEqual(patch.get("charts", {})[key].rev, 3)

    async def test_fingerprint_scopes_series_day_and_process(self):
        store = self.service.series
        price = store.rows["sh000001"]
        first = intraday.series_delta(price, None)
        for cursor in ("99999999999.bad", "invalid", first.cursor):
            self.assertIsNone(
                intraday.series_delta(store.rows["breadth"], cursor).replace_from
            )
        other = price.model_copy(update={"trade_date": self.day.replace(day=10)})
        self.assertIsNone(intraday.series_delta(other, first.cursor).replace_from)
        with patch.object(intraday, "_cursor_key", b"restarted"):
            self.assertIsNone(intraday.series_delta(price, first.cursor).replace_from)
        self.assertIsNone(store.delta("sh000001", other.trade_date))

    async def test_review_reuses_one_batch_even_when_selected_day_is_live(self):
        saved = intraday.SeriesStore()
        saved.put(
            PriceSeries(
                symbol="sh000001",
                trade_date=self.day,
                points=[PricePoint(time="10:00", price=3020)],
            )
        )
        with (
            patch.object(api, "_reviews", SingleFlightCache(1)),
            patch.object(
                api, "read_review", return_value=(self.service.snapshot, saved)
            ) as fetch,
        ):
            state, lines = await asyncio.gather(
                api.state(self.day, Response()),
                api.series("sh000001", self.day, Response(), review=True),
            )
        fetch.assert_called_once_with(self.day, api.archive)
        self.assertNotIn("points", state.model_dump_json())
        self.assertEqual(lines["sh000001"].points, saved.rows["sh000001"].points)

    async def test_missing_date_does_not_substitute_another_day(self):
        with (
            patch.object(api, "_reviews", SingleFlightCache(1)),
            patch.object(api, "read_review", return_value=None),
        ):
            with self.assertRaises(HTTPException) as error:
                await api.series("turnover", self.day.replace(day=6), Response())
        self.assertEqual(error.exception.status_code, 404)

    async def test_etf_and_market_series_share_one_request_and_cursor(self):
        day = EtfSeries(symbol="sh510300", trade_date=self.day, points=[], means=[2])
        with patch.object(api, "etf_days", return_value={day.symbol: day}):
            rows = await api.series("turnover,sh510300", self.day, Response())
            cursors = ",".join(row.cursor or "" for row in rows.values())
            delta = await api.series("turnover,sh510300", self.day, Response(), cursors)
        self.assertEqual([v.replace_from for v in delta.values()], [0, 0])
        self.assertEqual(self.service.snapshot.charts[day.symbol].rev, 1)

    async def get(self, path: str, query: str = ""):
        messages = []

        async def receive():
            return {"type": "http.request"}

        async def send(message):
            messages.append(message)

        await app(
            {
                "type": "http",
                "method": "GET",
                "path": path,
                "headers": [],
                "query_string": query.encode(),
            },
            receive,
            send,
        )
        self.assertEqual(messages[0]["status"], 200, messages)
        return json.loads(messages[1]["body"])

    async def test_http_calendar_and_discriminated_deltas(self):
        meta = await self.get("/api/meta")
        self.assertEqual(meta["quote_delay_ms"], QUOTE_DELAY.total_seconds() * 1000)
        self.assertEqual(meta["sessions"]["HK"], [[570, 720], [780, 960]])
        self.assertEqual([entry["symbol"] for entry in meta["indexes"]], list(INDEXES))
        query = f"date={self.day}&symbols=sh000001,breadth,funding,turnover"
        rows = await self.get("/api/series", query)
        self.assertEqual(
            [row["kind"] for row in rows.values()],
            ["price", "breadth", "funding", "turnover"],
        )
        self.assertEqual(rows["funding"]["points"][0]["main_net"], 42)
        self.assertEqual(rows["sh000001"]["points"][0]["leading_value"], 3009)
        delta = await self.get(
            "/api/series", query + "&cursors=" + rows["sh000001"]["cursor"]
        )
        self.assertEqual(delta["sh000001"]["replace_from"], 1)
        self.assertIsNone(delta["breadth"]["replace_from"])

    async def test_batch_securities_publish_one_revision_and_never_leak_points(self):
        revision = self.service.revision
        codes = ["sh510300", "sz159915"]
        days = {
            key: EtfSeries(symbol=key, trade_date=self.day, points=[], means=[3])
            for key in codes
        }
        with (
            patch.object(api, "etf_days", return_value=days),
            patch.object(
                api.source.queries.stocks.get("sh600000"),
                "minutes",
                return_value=self.chart.points,
            ),
        ):
            rows = await self.get(
                "/api/series", f"date={self.day}&symbols=sh600000," + ",".join(codes)
            )
        self.assertEqual(rows["sh600000"]["kind"], "price")
        self.assertEqual(rows["sh510300"]["means"], [3])
        self.assertEqual(self.service.revision, revision + 1)
        self.assertEqual(
            set(self.service.engine.since(revision).get("charts", {})),
            {"sh600000", *codes},
        )
        self.assertNotIn("points", self.service.snapshot.model_dump_json())
        self.assertFalse(self.service.archive.read(self.day))

    async def test_historical_security_without_archive_does_not_replace_live_data(self):
        stamp = datetime(2026, 12, 9, 9, 31, tzinfo=SHANGHAI)
        with patch.object(TdxClient, "from_hosts") as connect:
            get = connect.return_value.bars.get
            get.side_effect = [
                SimpleNamespace(
                    bars=[
                        SimpleNamespace(time=stamp.replace(day=i)) for i in (9, 10, 11)
                    ]
                ),
                SimpleNamespace(
                    bars=[SimpleNamespace(time=stamp, open=8, high=12, low=8, close=10)]
                ),
            ]
            rows = await self.get(
                "/api/series", "date=2026-12-09&symbols=sh600001&review=true"
            )
            self.assertEqual(get.call_args.kwargs["start"], 240)
        self.assertEqual(rows["sh600001"]["points"][0]["price"], 10)
        self.assertNotIn("sh600001", self.service.snapshot.charts)

    async def test_overseas_daily_bars_do_not_invent_volume(self):
        sample = {"rc": 0, "data": {"klines": ["2026-12-11,100,101,102,99"]}}
        with patch("ashboard.http.get_json", return_value=sample) as request:
            for code, secid in (
                ("HZ5017", "124.HSTECH"),
                ("N225", "100.N225"),
                ("KS11", "100.KS11"),
                ("TWII", "100.TWII"),
            ):
                rows = await self.get(f"/api/candles/{code}")
                self.assertIn("secid=" + secid, request.call_args.args[0])
                self.assertEqual(
                    rows,
                    [
                        {
                            "date": "2026-12-11",
                            "open": 100,
                            "close": 101,
                            "high": 102,
                            "low": 99,
                        }
                    ],
                )
