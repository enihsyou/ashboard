import asyncio
import json
import unittest
from contextlib import aclosing
from copy import deepcopy
from datetime import date, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

from eltdx import TdxClient
from fastapi import HTTPException, Response

from ashboard import intraday, metrics
from ashboard.api import charts as api
from ashboard.api.events import events
from ashboard.app import app
from ashboard.cache_utils import SingleFlightCache
from ashboard.calendar import MAINLAND, MAINLAND_MINUTES, SHANGHAI, minute_label
from ashboard.history import DaySeriesLog, complete_session
from ashboard.models import (
    BreadthPoint,
    EtfFrame,
    EtfMinute,
    EtfProduct,
    EtfSeries,
    Feed,
    FlowPoint,
    Funding,
    IndexPricePoint,
    IndexPriceSeries,
    IndexRead,
    MinutePricePoint,
    Observation,
    PricePoint,
    PriceSeries,
    Quote,
    Turnover,
    TurnoverPoint,
    UpDownCount,
)
from ashboard.service import MarketService
from tests.market_fixtures import market_flow
from tests.metric_samples import expect_metric


def etf_session(day: date) -> EtfSeries:
    return EtfSeries(
        symbol="sh510300",
        trade_date=day,
        points=[
            EtfMinute(index=i, price=3, high=3, low=3, amount=i, volume_lots=1)
            for i in range(MAINLAND_MINUTES)
        ],
        means=[2.0] * MAINLAND_MINUTES,
    )


class SeriesTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.service = MarketService(
            api.source, "test", archive=DaySeriesLog(self.root)
        )
        self.enterContext(patch.object(api, "market", self.service))
        self.enterContext(patch.object(api, "archive", self.service.archive))
        self.enterContext(patch("ashboard.api.events.market", self.service))
        now = datetime(2026, 12, 11, 10, 0, tzinfo=SHANGHAI)
        self.day = now.date()
        self.journal = self.root / f"series-{self.day}.jsonl"
        self.chart = IndexRead(
            quote=Quote(symbol="sh000001", name="上证指数", previous_close=3000),
            chart_feed=Feed(as_of=now),
            chart_state="ready",
            points=[
                IndexPricePoint(
                    time="10:00", price=3010, high=3010, low=3010, leading_value=3009
                ),
                IndexPricePoint(time="10:01", price=3012, high=3012, low=3012),
            ],
        )
        await self.service._publish(
            Observation(
                trade_date=self.day,
                charts=[
                    self.chart,
                    IndexRead(
                        quote=Quote(symbol="HZ5017", name="恒生科技"),
                        points=[PricePoint(time="10:00", price=4100)],
                        chart_state="ready",
                    ),
                ],
                breadth_points=[
                    BreadthPoint(time="10:00", movers=UpDownCount(up=10, down=12))
                ],
                funding=Funding(
                    points=[FlowPoint(time="10:00", market=market_flow(42))]
                ),
                turnover=Turnover(
                    points=[TurnoverPoint(time="10:00", minute=5, total=100)]
                ),
            )
        )

    async def test_state_is_scalar_and_typed_series_are_batched(self):
        stream = await self.enterAsyncContext(aclosing(events()))
        await anext(stream)
        event = await anext(stream)
        if event.event == "calendar":
            event = await anext(stream)
        self.assertEqual(event.event, "snapshot")
        raw = event.raw_data or ""
        self.assertNotIn('"points"', raw)
        self.assertEqual(json.loads(raw)["trade_date"], self.day.isoformat())
        self.assertEqual(self.service.snapshot.trade_date, self.day)
        keys = "sh000001,HZ5017,breadth,turnover,funding"
        lines = await api.series(keys, self.day, Response())
        self.assertEqual(list(lines), keys.split(","))
        self.assertEqual(
            lines["HZ5017"].points[0].model_dump(), {"time": "10:00", "price": 4100}
        )
        self.assertEqual(
            [line.kind for line in lines.values()],
            ["index", "overseas", "breadth", "turnover", "funding"],
        )
        self.assertNotIn("sessions", raw)

    async def test_series_metrics_separate_full_delta_and_fallback(self):
        self.enterContext(patch.object(metrics, "enabled", True))
        key = self.chart.quote.symbol

        def count(metric, mode):
            return (
                metrics.registry.get_sample_value(
                    "ashboard_series_" + metric + "_total",
                    {"kind": "index", "mode": mode},
                )
                or 0
            )

        cursor = ""
        for mode, points in (("full", 2), ("delta", 1), ("fallback", 2)):
            before = count("responses", mode), count("points", mode)
            result = await api.series(key, self.day, Response(), cursor)
            self.assertEqual(count("responses", mode), before[0] + 1)
            self.assertEqual(count("points", mode), before[1] + points)
            cursor = result[key].cursor if mode == "full" else "invalid"
            assert cursor

    async def test_batch_times_distinct_stock_reads_and_excludes_singletons_from_serial(
        self,
    ):
        for name, delta in (
            ("batch_size_sum", 3),
            ("batch_duration_seconds_count", 2),
            ("batch_duration_seconds_sum", 11),
            ("stock_duration_seconds_count", 3),
            ("stock_duration_seconds_sum", 7),
            ("stock_serial_seconds_count", 1),
            ("stock_serial_seconds_sum", 2),
        ):
            expect_metric(self, "series_" + name, delta, mode="live")
        # First batch reads for 3 s and 2 s; the second reads one stock for 2 s.
        with (
            patch.object(
                api.source.queries.series.get("sh600000"), "minutes", return_value=[]
            ),
            patch.object(
                api.source.queries.series.get("sh600001"), "minutes", return_value=[]
            ),
            patch.object(
                metrics, "monotonic", side_effect=[0, 1, 4, 4, 6, 7, 10, 11, 13, 14]
            ),
        ):
            await api.series("sh600000,sh600001,sh600000", self.day, Response())
            await api.series("sh600001", self.day, Response())

    async def test_failed_review_read_still_records_stock_and_batch_time(self):
        expect_metric(self, "series_batch_duration_seconds_count", 1, mode="review")
        expect_metric(self, "series_stock_duration_seconds_count", 1, mode="review")
        expect_metric(self, "series_stock_serial_seconds_count", 0, mode="review")
        with (
            patch.object(
                api.source.queries.series.get("sh600000"),
                "historical_minutes",
                side_effect=OSError("offline"),
            ),
            self.assertLogs("ashboard.api.shared", level="WARNING"),
            self.assertRaises(HTTPException) as caught,
        ):
            await api.series("sh600000", self.day, Response(), review=True)
        self.assertEqual(caught.exception.status_code, 503)

    async def test_revisions_count_each_prefix_field_once_and_skip_misaligned_values(
        self,
    ):
        for field, count in (("time", 2), ("price", 1), ("momentum", 1), ("high", 0)):
            expect_metric(self, "index_prefix_revisions_total", count, field=field)
        store = self.service.series
        line = store.rows["sh000001"]
        assert isinstance(line, IndexPriceSeries)
        longer = line.model_copy(deep=True)
        longer.points[-1].high += 1
        longer.points.append(longer.points[-1].model_copy(update={"time": "10:02"}))
        store.put(longer)
        revised = longer.model_copy(deep=True)
        for point in revised.points:
            point.price += 1
            point.momentum = 3
        store.put(revised)
        shifted = longer.model_copy(deep=True)
        shifted.points[1].time = "09:59"
        store.put(shifted)
        store.put(line)
        store.put(line.model_copy(update={"trade_date": date(2026, 12, 14)}))

    async def test_revised_prefix_rejects_cursor_and_increments_only_changed_line(self):
        # Fresh token, then the extended curve and the shorter retained prefix, then fallback.
        labels = dict(stage="fingerprint", kind="index")
        expect_metric(self, "series_work_duration_seconds_count", 4, **labels)
        expect_metric(self, "series_work_points_total", 1 + 2 + 1 + 2, **labels)
        expect_metric(self, "index_prefix_revisions_total", 1, field="leading_value")
        key = self.chart.quote.symbol
        store = self.service.series
        first = store.delta(key, self.day)
        assert first and first.cursor
        await self.service._publish(Observation(charts=[deepcopy(self.chart)]))
        self.assertEqual(self.service.revision, 1)
        changed = deepcopy(self.chart)
        changed.points[-1].price = 3013
        changed.points.append(
            IndexPricePoint(time="10:02", price=3015, high=3015, low=3015)
        )
        await self.service._publish(Observation(charts=[changed]))
        delta = store.delta(key, self.day, first.cursor)
        assert delta
        self.assertEqual(delta.replace_from, 1)
        self.assertEqual(delta.points, changed.points[1:])
        corrected = deepcopy(changed)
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
            IndexPriceSeries(
                symbol="sh000001",
                trade_date=self.day,
                points=[IndexPricePoint(time="10:00", price=3020, high=3020, low=3020)],
            )
        )
        with (
            patch.object(api, "_reviews", SingleFlightCache("review", 1)),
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
            patch.object(api, "_reviews", SingleFlightCache("review", 1)),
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
        self.assertNotIn(day.symbol, self.service.snapshot.charts)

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
        self.assertEqual(meta["review_days"], 50)
        self.assertEqual(meta["quote_delay_ms"], 120_000)
        self.assertEqual(meta["sessions"]["HK"], [[570, 720], [780, 960]])
        self.assertEqual(
            [(entry["symbol"], entry["session_key"]) for entry in meta["indexes"]],
            [
                ("sh000001", "CN"),
                ("sz399001", "CN"),
                ("sz399006", "CN"),
                ("sh000688", "CN"),
                ("HZ5017", "HK"),
                ("N225", "JP"),
                ("KS11", "KR"),
                ("TWII", "TW"),
            ],
        )
        query = f"date={self.day}&symbols=sh000001,breadth,funding,turnover"
        rows = await self.get("/api/series", query)
        self.assertEqual(
            {symbol: row["kind"] for symbol, row in rows.items()},
            {
                "sh000001": "index",
                "breadth": "breadth",
                "funding": "funding",
                "turnover": "turnover",
            },
        )
        self.assertEqual(rows["funding"]["points"][0]["market"]["main_net"], 42)
        self.assertEqual(rows["sh000001"]["points"][0]["leading_value"], 3009)
        delta = await self.get(
            "/api/series", query + "&cursors=" + rows["sh000001"]["cursor"]
        )
        self.assertEqual(delta["sh000001"]["replace_from"], 1)
        self.assertIsNone(delta["breadth"]["replace_from"])

    async def test_live_securities_do_not_publish_or_archive_intraday_reads(self):
        self.enterContext(patch("ashboard.api.events.session_changes", return_value={}))
        stream = await self.enterAsyncContext(aclosing(events()))
        await anext(stream)
        await anext(stream)
        revision = self.service.revision
        before = self.journal.read_bytes()
        codes = ["sh510300", "sz159915"]
        days = {
            key: EtfSeries(symbol=key, trade_date=self.day, points=[], means=[3])
            for key in codes
        }
        with (
            patch.object(api, "etf_days", return_value=days),
            patch.object(
                api.source.queries.series.get("sh600000"),
                "minutes",
                return_value=self.chart.points,
            ),
        ):
            rows = await self.get(
                "/api/series", f"date={self.day}&symbols=sh600000," + ",".join(codes)
            )
        self.assertEqual(rows["sh600000"]["kind"], "price")
        self.assertEqual(rows["sh510300"]["means"], [3])
        self.assertEqual(self.service.revision, revision)
        self.assertEqual(self.service.engine.since(revision), {})
        for key in ["sh600000", *codes]:
            self.assertNotIn(key, self.service.snapshot.charts)
            self.assertNotIn(key, self.service.series.rows)
        self.assertEqual(self.journal.read_bytes(), before)
        await self.service._publish(Observation(phase="break"))
        update = json.loads((await anext(stream)).raw_data or "")
        self.assertEqual(update["phase"], "break")
        self.assertNotIn("charts", update)

    async def test_etf_activity_reuses_hits_and_revises_from_the_first_changed_bar(
        self,
    ):
        day = self.day
        line = etf_session(day)
        line.floor = 1
        line.points = line.points[:30]
        revised = line.model_copy(
            update={
                "points": [
                    *line.points[:25],
                    line.points[25].model_copy(update={"amount": 0}),
                    *line.points[26:],
                    etf_session(day).points[30],
                ]
            }
        )
        now = datetime(2026, 12, 11, 10, 0, tzinfo=SHANGHAI)
        with (
            patch.object(api, "datetime", wraps=datetime) as clock,
            patch("ashboard.cache_utils.monotonic", return_value=0) as elapsed,
            patch.object(api, "_activity", SingleFlightCache("etf_activity", 2)),
            patch.object(api, "_rosters", SingleFlightCache("etf_roster", 2)),
            patch.object(
                api,
                "broad_etfs",
                return_value={line.symbol: EtfProduct(name="沪深300ETF")},
            ),
            patch.object(
                api,
                "etf_days",
                side_effect=[{line.symbol: line}, {line.symbol: revised}],
            ),
        ):
            clock.now.return_value = now
            initial = await api.etf_activity(day)
            clock.now.return_value = now.replace(minute=1)
            elapsed.return_value = 61
            current = await api.etf_activity(day)
            self.assertEqual(current.rows[0].hits, api.volume_hits(revised))
            self.assertIs(current.rows[0].hits[0], initial.rows[0].hits[0])
            self.assertEqual(initial.rows[0].hits, api.volume_hits(line))
            self.assertIs(await api.etf_activity(day), current)

    async def test_etf_stream_shares_computation_and_restores_archived_baseline(self):
        day = self.day
        previous = etf_session(day)
        self.service.archive.append([previous])
        updated = previous.model_copy(deep=True)
        updated.floor = 100.0
        updated.means = [30.0] * MAINLAND_MINUTES
        now = datetime(2026, 12, 11, 15, 1, tzinfo=SHANGHAI)
        with (
            patch.object(api, "datetime", wraps=datetime) as clock,
            patch.object(api, "_activity", SingleFlightCache("etf_activity", 2)),
            patch.object(api, "_rosters", SingleFlightCache("etf_roster", 2)),
            patch.object(
                api,
                "broad_etfs",
                return_value={
                    updated.symbol: EtfProduct(name="沪深300ETF", benchmark="沪深300")
                },
            ) as roster,
            patch.object(
                api, "etf_days", return_value={updated.symbol: updated}
            ) as load,
            patch("ashboard.api.shared.market", self.service),
        ):
            clock.now.return_value = now
            first, second = api.etf_events(day), api.etf_events(day)
            a, b = await asyncio.gather(anext(first), anext(second))
            self.assertEqual(a.event, "final")
            self.assertEqual(a.data, b.data)
            self.assertEqual(a.data.rows[0].latest, 239)
            self.assertEqual(a.data.rows[0].hits[0].index, 151)
            self.assertNotIn("points", a.data.rows[0].model_dump())
            self.assertEqual([row async for row in first], [])
            self.assertEqual([row async for row in second], [])
            restored = DaySeriesLog(self.root)
            with (
                patch.object(api, "archive", restored),
                patch.object(api, "_rosters", SingleFlightCache("etf_roster", 2)),
            ):
                self.assertEqual(api._read_activity(day).frame, a.data)
            roster.assert_called_once()
            load.assert_called_once()

    async def test_etf_subscription_stops_after_first_update_when_viewer_leaves(self):
        now = datetime(2026, 12, 11, 10, 1, tzinfo=SHANGHAI)
        with (
            patch("ashboard.api.shared.market", self.service),
            patch.object(api, "datetime", wraps=datetime) as clock,
            patch.object(
                api, "etf_activity", return_value=EtfFrame(rows=[], surges=[])
            ) as load,
        ):
            clock.now.return_value = now
            stream = api.etf_events(self.day)
            self.assertEqual((await anext(stream)).event, "message")
            await stream.aclose()
            load.assert_awaited_once_with(self.day)

    async def test_etf_unavailable_retries_once_at_close(self):
        with (
            patch("ashboard.api.shared.market", self.service),
            patch.object(api, "datetime", wraps=datetime) as clock,
            patch.object(api, "etf_activity", side_effect=HTTPException(503)) as load,
            patch.object(asyncio, "sleep") as sleep,
        ):
            clock.now.return_value = datetime(2026, 12, 11, 15, 1, tzinfo=SHANGHAI)
            frames = [frame async for frame in api.etf_events(self.day)]
            self.assertEqual(
                [(frame.event, frame.data) for frame in frames],
                [("unavailable", {"final": False}), ("unavailable", {"final": True})],
            )
            sleep.assert_awaited_once_with(5)
            self.assertEqual(load.await_count, 2)

    async def test_etf_lunch_skips_to_first_afternoon_bar(self):
        with (
            patch("ashboard.api.shared.market", self.service),
            patch.object(api, "datetime", wraps=datetime) as clock,
            patch.object(
                api,
                "etf_activity",
                side_effect=[EtfFrame(rows=[], surges=[]), HTTPException(404)],
            ),
            patch.object(asyncio, "sleep") as sleep,
        ):
            clock.now.return_value = datetime(2026, 12, 11, 12, 30, tzinfo=SHANGHAI)
            stream = api.etf_events(self.day)
            self.assertEqual((await anext(stream)).event, "message")
            with self.assertRaises(HTTPException) as error:
                await anext(stream)
            self.assertEqual(error.exception.status_code, 404)
            sleep.assert_awaited_once_with(31 * 60 + 3)

    async def test_only_complete_etf_with_means_is_archived_once_before_delta(self):
        full = etf_session(self.day)
        before = self.journal.read_bytes()
        revision = self.service.revision
        with patch.object(api, "etf_days") as fetch:
            for update in ({"points": full.points[:-1]}, {"means": full.means[:-1]}):
                fetch.return_value = {full.symbol: full.model_copy(update=update)}
                await api.series(full.symbol, self.day, Response())
                self.assertEqual(self.journal.read_bytes(), before)
            fetch.return_value = {full.symbol: full}
            first = await api.series(full.symbol, self.day, Response())
            cursor = first[full.symbol].cursor
            assert cursor
            delta = await api.series(full.symbol, self.day, Response(), cursor)
        self.assertEqual(delta[full.symbol].replace_from, MAINLAND_MINUTES - 1)
        self.assertEqual(self.service.revision, revision)
        self.assertNotIn(full.symbol, self.service.snapshot.charts)
        self.assertEqual(len(self.journal.read_bytes()[len(before) :].splitlines()), 1)
        restored = DaySeriesLog(self.root).read(self.day)
        self.assertEqual(restored[full.symbol], full)

    async def test_review_completes_old_stock_and_etf_but_only_saves_etf(self):
        prices = [MinutePricePoint(time="09:30", price=10, high=10, low=10)] + [
            MinutePricePoint(time=minute_label(i), price=10, high=10, low=10)
            for start, end in MAINLAND.sessions_minutes()
            for i in range(start + 1, end + 1)
        ]
        stock = PriceSeries(
            symbol="sh600000", trade_date=self.day, points=prices[:1], previous_close=9
        )
        full = etf_session(self.day)
        api.archive.append([stock, full.model_copy(update={"means": []})])
        with (
            patch.object(
                api.source.queries.series.get(stock.symbol),
                "historical_minutes",
                return_value=prices,
            ) as stocks,
            patch.object(api, "etf_days", return_value={full.symbol: full}) as funds,
        ):
            rows = await api.series(
                "sh600000,sh510300", self.day, Response(), review=True
            )
            await api.series(full.symbol, self.day, Response(), review=True)
        stocks.assert_called_once_with(self.day)
        funds.assert_called_once_with(self.day, [full.symbol], True)
        price = rows[stock.symbol]
        assert isinstance(price, PriceSeries)
        self.assertEqual(price.previous_close, 9)
        self.assertEqual(price.points, prices)
        self.assertTrue(complete_session(price))
        self.assertFalse(
            complete_session(price.model_copy(update={"points": prices[1:]}))
        )
        self.assertTrue(complete_session(full))
        self.assertEqual(rows[full.symbol].points, full.points)
        restored = DaySeriesLog(self.root).read(self.day)
        self.assertEqual(restored[stock.symbol], stock)
        self.assertEqual(restored[full.symbol], full)

    async def test_partial_history_survives_errors_missing_and_shorter_upstream(self):
        day = self.day.replace(day=10)
        stock = PriceSeries(
            symbol="sh600000",
            trade_date=day,
            points=[MinutePricePoint(time="10:00", price=10, high=10, low=10)],
        )
        full = etf_session(day)
        fund = full.model_copy(update={"points": full.points[:2]})
        api.archive.append([stock, fund])
        tail = full.model_copy(update={"points": full.points[2:], "means": []})
        with (
            patch.object(
                api.source.queries.series.get(stock.symbol),
                "historical_minutes",
                side_effect=[OSError("offline"), [], stock.points[:1]],
            ) as stocks,
            patch.object(
                api,
                "etf_days",
                side_effect=[ValueError("offline"), {}, {fund.symbol: tail}],
            ) as funds,
        ):
            with self.assertLogs("ashboard.api.shared", "WARNING"):
                failed = await api.series("sh600000,sh510300", day, Response())
            missing = await api.series("sh600000,sh510300", day, Response())
            partial = await api.series("sh600000,sh510300", day, Response())
        self.assertEqual((stocks.call_count, funds.call_count), (3, 3))
        for rows in (failed, missing):
            self.assertEqual(rows[stock.symbol].points, stock.points)
            self.assertEqual(rows[fund.symbol].points, fund.points)
        self.assertEqual(partial[stock.symbol].points, stock.points)
        self.assertEqual(partial[fund.symbol].points, full.points)
        self.assertEqual(DaySeriesLog(self.root).read(day)[fund.symbol], full)

    async def test_upstream_failure_without_requested_archive_still_reports_503(self):
        with (
            patch.object(api, "etf_days", side_effect=OSError("offline")),
            self.assertLogs("ashboard.api.shared", "WARNING"),
            self.assertRaises(HTTPException) as error,
        ):
            await api.series("sh510300", self.day, Response(), review=True)
        self.assertEqual(error.exception.status_code, 503)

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
                    bars=[
                        SimpleNamespace(
                            time=stamp, open=8, high=12, low=8, close=10, amount=126
                        )
                    ]
                ),
            ]
            rows = await self.get(
                "/api/series", "date=2026-12-09&symbols=sh600001&review=true"
            )
            self.assertEqual(get.call_args.kwargs["start"], 240)
        self.assertEqual(
            rows["sh600001"]["points"],
            [
                {"time": "09:30", "price": 8, "high": 8, "low": 8},
                {"time": "09:31", "price": 10, "high": 12, "low": 8, "amount": 126},
            ],
        )
        self.assertNotIn("sh600001", self.service.snapshot.charts)

    async def test_candle_limit_applies_after_filtering_closed_sessions(self):
        now = datetime(2026, 12, 11, 15, 30, tzinfo=SHANGHAI)
        days = [str(now.date() - timedelta(days=i)) for i in range(65, -1, -1)]
        sample = {
            "rc": 0,
            "data": {"klines": [f"{day},100,101,102,99" for day in days]},
        }
        path = "/api/candles/HZ5017"
        with (
            patch("ashboard.http.get_json", return_value=sample),
            patch("ashboard.api.securities.datetime") as clock,
        ):
            clock.now.return_value = now
            self.assertEqual((await self.get(path, "limit=1"))[0]["date"], days[-1])
            rows = await self.get(path, "closed=true&limit=60")
            self.assertEqual([row["date"] for row in rows], days[-61:-1])
            self.assertEqual(len(await self.get(path, "closed=true")), 65)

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
