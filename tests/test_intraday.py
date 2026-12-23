import asyncio
import json
import unittest
from datetime import date, datetime
from unittest.mock import patch

from fastapi import HTTPException, Response
from pydantic import MISSING

from ashboard import intraday
from ashboard.api import charts as api
from ashboard.app import events
from ashboard.cache_utils import SingleFlightCache
from ashboard.calendar import SHANGHAI
from ashboard.models import (
    Breadth,
    BreadthIntraday,
    BreadthPoint,
    Feed,
    FlowValues,
    Funding,
    MarketSnapshot,
    MarketUpdate,
    PriceIntraday,
    PricePoint,
    Quote,
    Turnover,
    TurnoverPoint,
)


class IntradayTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        now = datetime(2026, 12, 11, 10, 0, tzinfo=SHANGHAI)
        self.day = now.date()
        self.quote = Quote(
            symbol="sh000001",
            name="上证指数",
            market="沪",
            currency="CNY",
            previous_close=3000,
            chart_feed=Feed(as_of=now),
            chart_state="ready",
            points=[
                PricePoint(
                    time="10:00", price=3010, amount=20, momentum=1, leading_value=3009
                )
            ],
        )
        self.data = MarketSnapshot(
            source="test",
            generated_at=now,
            trade_date=self.day,
            indexes=[
                self.quote,
                Quote(
                    symbol="HZ5017",
                    name="恒生科技",
                    market="港",
                    currency="HKD",
                    points=self.quote.points,
                ),
            ],
            breadth=Breadth(
                points=[BreadthPoint(time="10:00", up=10, down=12)],
                points_state="ready",
            ),
        )
        self.enterContext(patch.object(api.market, "snapshot", self.data))

    def test_dates_stay_typed_until_json_serialization(self):
        update = MarketUpdate(trade_date=self.day, previous_trade_date=None)
        self.data.anomalies.trade_date = self.day
        for model in (self.data, self.data.anomalies, update):
            self.assertIsInstance(model.model_dump()["trade_date"], date)
            raw = model.model_dump_json()
            self.assertEqual(json.loads(raw)["trade_date"], self.day.isoformat())
            self.assertEqual(type(model).model_validate_json(raw).trade_date, self.day)
        self.assertIsNone(json.loads(update.model_dump_json())["previous_trade_date"])

    async def test_snapshot_and_stream_leave_series_to_dated_endpoint(self):
        summary = intraday.summary(self.data)
        self.assertEqual(summary.indexes[0].points, [])
        self.assertEqual(summary.breadth.points, [])
        self.assertTrue(summary.indexes[1].points)
        stream = events()
        self.addAsyncCleanup(stream.aclose)
        self.assertEqual((await anext(stream)).event, "clock")
        raw_data = (await anext(stream)).raw_data
        assert raw_data is not None
        self.assertEqual(json.loads(raw_data), summary.model_dump(mode="json"))
        price = await api.intraday("sh000001", self.day, Response())
        counts = await api.intraday("breadth", self.day, Response())
        assert price.kind == "price"
        self.assertEqual(price.previous_close, 3000)
        self.assertEqual(price.points, self.quote.points)
        assert counts.kind == "breadth"
        self.assertEqual(counts.points[0].up, 10)

    async def test_daily_turnover_is_not_embedded_and_corrects_the_open_minute(self):
        points = [
            TurnoverPoint(time="09:31", total=100, minute=100),
            TurnoverPoint(time="09:32", total=120, minute=20),
        ]
        self.data.turnover = Turnover(feed=Feed(status="live"), points=points)
        self.data.previous_trade_date = date(2026, 12, 10)
        stream = events()
        self.addAsyncCleanup(stream.aclose)
        self.assertEqual((await anext(stream)).event, "clock")
        raw_data = (await anext(stream)).raw_data
        assert raw_data
        frame = json.loads(raw_data)
        self.assertEqual(frame["previous_trade_date"], "2026-12-10")
        self.assertEqual(frame["turnover"]["points"], [])
        update = MarketUpdate(turnover=self.data.turnover.model_copy(deep=True))
        same = intraday.notification(update, self.data)
        self.assertNotIn("turnover", same.model_fields_set)
        chart = await api.turnover(self.day, Response())
        self.assertEqual(chart.points, points)
        assert chart.cursor
        points[-1].total = 125
        points[-1].minute = 25
        changed = intraday.notification(update, self.data)
        assert changed.turnover is not MISSING
        self.assertEqual(changed.turnover.points, [])
        delta = await api.turnover(self.day, Response(), chart.cursor)
        self.assertEqual(delta.replace_from, 1)
        self.assertEqual(delta.points, points[1:])
        points[0].total = 99
        self.assertIsNone(
            (await api.turnover(self.day, Response(), chart.cursor)).replace_from
        )
        self.assertEqual(len(self.data.turnover.points), 2)
        self.data.turnover.feed.as_of = self.data.generated_at.replace(day=10)
        with self.assertRaises(HTTPException) as error:
            await api.turnover(self.day, Response())
        self.assertEqual(error.exception.status_code, 404)

    async def test_turnover_does_not_substitute_another_day_for_missing_data(self):
        with (
            patch.object(intraday, "_reviews", SingleFlightCache(1)),
            patch.object(intraday, "review", return_value=None),
        ):
            with self.assertRaises(HTTPException) as error:
                await api.turnover(self.day.replace(day=6), Response())
        self.assertEqual(error.exception.status_code, 404)

    async def test_cursor_replaces_open_minute_and_rechecks_retained_prefix(self):
        async def read(cursor: str | None = None) -> PriceIntraday | BreadthIntraday:
            return await api.intraday(
                self.quote.symbol, self.day, Response(), cursor=cursor
            )

        points = self.quote.points
        points.append(PricePoint(time="10:01", price=3012))
        chart = await read()
        self.assertIsNone(chart.replace_from)
        for price in (3013, 3014):
            points[-1].price = price
            chart = await read(chart.cursor)
            self.assertEqual(chart.replace_from, 1)
            self.assertEqual(chart.points, points[1:])

        points.append(PricePoint(time="10:02", price=3015))
        chart = await read(chart.cursor)
        self.assertEqual(chart.replace_from, 1)
        self.assertEqual(chart.points, points[1:])
        points[0].leading_value = 3011
        full = await read(chart.cursor)
        self.assertIsNone(full.replace_from)
        self.assertEqual(full.points, points)
        points.pop()
        for cursor in (full.cursor, "99999999999.bad", "invalid"):
            self.assertIsNone((await read(cursor)).replace_from)

    async def test_breadth_cursor_is_scoped_to_trade_day_and_process(self):
        async def read(cursor: str | None = None) -> PriceIntraday | BreadthIntraday:
            return await api.intraday("breadth", self.day, Response(), cursor=cursor)

        chart = await read()
        self.data.breadth.points[0].down += 1
        self.assertEqual((await read(chart.cursor)).replace_from, 0)
        price = await api.intraday(self.quote.symbol, self.day, Response())
        self.assertIsNone((await read(price.cursor)).replace_from)
        with patch.object(intraday, "_cursor_key", b"restarted"):
            self.assertIsNone((await read(chart.cursor)).replace_from)
        self.day = self.day.replace(day=10)
        self.data.trade_date = self.day
        self.assertIsNone((await read(chart.cursor)).replace_from)

    def test_same_minute_correction_notifies_only_changed_charts(self):
        update = MarketUpdate(
            index_charts=[self.quote], breadth_points=self.data.breadth.points
        )
        same = intraday.notification(update, self.data)
        self.assertFalse(same.index_charts)
        self.assertNotIn("breadth_points", same.model_fields_set)
        corrected = update.model_copy(deep=True)
        assert corrected.breadth_points is not MISSING
        corrected.index_charts[0].points[0].leading_value = 3011
        corrected.breadth_points[0].down = 13
        changed = intraday.notification(corrected, self.data)
        self.assertEqual(changed.index_charts[0].points, [])
        self.assertEqual(changed.breadth_points, [])
        self.assertEqual(corrected.index_charts[0].points[0].leading_value, 3011)

    async def test_review_reuses_one_batch_even_when_selected_day_is_live(self):
        archived = self.data.model_copy(deep=True)
        archived.indexes[0].points[0].leading_value = 3020
        response = Response()
        with (
            patch.object(intraday, "_reviews", SingleFlightCache(1)),
            patch.object(intraday, "review", return_value=archived) as read,
        ):
            summary, price, breadth = await asyncio.gather(
                api.review_snapshot(self.day, response),
                api.intraday("sh000001", self.day, Response(), review=True),
                api.intraday("breadth", self.day, Response(), review=True),
            )
        read.assert_called_once_with(self.day, api.source.queries.turnovers)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual(summary.indexes[0].points, [])
        assert price.kind == "price"
        self.assertEqual(price.points[0].leading_value, 3020)
        self.assertEqual(breadth.points, archived.breadth.points)

    async def test_mismatched_price_day_is_rejected(self):
        assert self.quote.chart_feed is not None
        self.quote.chart_feed.as_of = self.data.generated_at.replace(day=10)
        with self.assertRaises(HTTPException) as exc:
            await api.intraday("sh000001", self.day, Response())
        self.assertEqual(exc.exception.status_code, 404)

    def test_review_without_funding_close_is_not_cached_long_term(self):
        self.assertFalse(intraday.complete(self.data))
        with_funding = self.data.model_copy(
            update={"funding": Funding(current=FlowValues(main_net=-100))}
        )
        self.assertTrue(intraday.complete(with_funding))
