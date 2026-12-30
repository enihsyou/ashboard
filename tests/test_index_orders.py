from datetime import datetime
from unittest import TestCase
from unittest.mock import patch

from ashboard import http
from ashboard.calendar import SHANGHAI
from ashboard.metrics import upstream_op
from ashboard.models import FlowPoint, Funding, FundingSeries, IndexOrders
from ashboard.series import merge_minutes
from ashboard.sources import eastmoney
from ashboard.sources.eltdx import EltdxSource
from tests.market_fixtures import market_flow
from tests.metric_samples import expect_upstream

NOW = datetime(2026, 12, 29, 15, 5, tzinfo=SHANGHAI)


def quote(hour, minute, second=0, **values):
    stamp = NOW.replace(hour=hour, minute=minute, second=second)
    return {
        "f12": "000001",
        "f13": 1,
        "f124": int(stamp.timestamp()),
        "f6": 100,
        "f64": 15,
        "f65": 5,
        "f70": 20,
        "f71": 30,
        **values,
    }


def flow(code, rows):
    return {
        "rc": 0,
        "data": {
            "code": code,
            "klines": [f"2026-12-29 {time},{n},0,0,0,{n}" for time, n in rows],
        },
    }


class IndexOrderTests(TestCase):
    def setUp(self):
        for client in (eastmoney._orders, eastmoney._hs300, eastmoney._flow):
            self.enterContext(patch.object(client, "cooldown_until", 0))

    def test_matching_minutes_and_single_batch(self):
        def get(url, **kwargs):
            if "ulist.np" in url:
                self.assertIn("1.000001,0.399001,0.399006,1.000688,1.000300", url)
                return {
                    "rc": 0,
                    "data": {
                        "diff": [
                            quote(15, 4),
                            quote(9, 30, 54, f12="000300"),
                            quote(9, 31, f12="399001", f13=0, f124=1),
                        ]
                    },
                }
            if "secid2" in url:
                return flow("000001", [("09:31", 4), ("09:32", 15), ("15:00", 100)])
            self.assertIn("secid=1.000300&", url)
            return flow("000300", [("09:31", 0), ("15:00", 70)])

        expect_upstream(self, "eastmoney", "funding", success=3)
        with (
            upstream_op("funding"),
            patch.object(http, "get_json", side_effect=get) as fetch,
        ):
            result = eastmoney.read_dashboard_flow(NOW.date(), NOW)
        self.assertEqual(fetch.call_count, 3)
        assert result and result.state.current
        self.assertEqual(result.state.current.main_net, 100)
        self.assertEqual([p.hs300_net for p in result.points], [0, None, 70])
        self.assertEqual(
            result.points[0].index_orders,
            {
                "sh000300": IndexOrders(
                    amount=100, inflow=35, outflow=35, sampled_at=34254
                )
            },
        )
        self.assertEqual(
            result.points[-1].index_orders,
            {
                "sh000001": IndexOrders(
                    amount=100, inflow=35, outflow=35, sampled_at=54000
                )
            },
        )

    def test_missing_optional_feeds_keep_market(self):
        with (
            patch.object(
                http,
                "get_json",
                side_effect=lambda url, **kw: (
                    flow("000001", [("09:31", 11)]) if "secid2" in url else {"rc": 102}
                ),
            ),
            self.assertLogs(http.log, "WARNING"),
        ):
            result = eastmoney.read_dashboard_flow(NOW.date(), NOW)
        assert result
        self.assertEqual(result.points[0].market.main_net, 11)
        self.assertIsNone(result.points[0].index_orders)
        self.assertIsNone(result.points[0].hs300_net)

    def test_revision_keeps_each_latest_sample_without_mixing_net_amounts(self):
        first = IndexOrders(amount=100, inflow=35, outflow=5, sampled_at=34254)
        late = first.model_copy(update={"sampled_at": 34232})
        old = FlowPoint(
            time="09:31",
            market=market_flow(10),
            hs300_net=2,
            index_orders={"sh000001": first, "sh000300": first},
        )
        new = FlowPoint(
            time="09:31", market=market_flow(15), index_orders={"sh000001": late}
        )
        (merged,) = merge_minutes([old], [new])
        self.assertIsNone(merged.hs300_net)
        self.assertEqual(merged.market.main_net, 15)
        self.assertEqual(merged.index_orders, old.index_orders)

    def test_early_sample_waits_for_matching_minute_then_expires_on_rollover(self):
        pending = eastmoney.PendingOrders()

        def get(url, **kwargs):
            if "ulist.np" in url:
                return {
                    "rc": 0,
                    "data": {
                        "diff": [quote(9, 31, 45)]
                        if not pending.samples
                        else [quote(9, 32, 50)]
                    },
                }
            return flow("000001" if "secid2" in url else "000300", rows)

        rows = [("09:31", 5)]
        with patch.object(http, "get_json", side_effect=get):
            first = eastmoney.read_dashboard_flow(NOW.date(), NOW, pending)
            assert first
            self.assertIsNone(first.points[0].index_orders)
            rows.append(("09:32", 6))
            second = eastmoney.read_dashboard_flow(NOW.date(), NOW, pending)
        assert second
        self.assertEqual(
            second.points[-1].index_orders,
            {
                "sh000001": IndexOrders(
                    amount=100, inflow=35, outflow=35, sampled_at=34305
                )
            },
        )
        self.assertEqual(list(pending.samples), ["09:33"])
        pending.collect(NOW.replace(day=30).date(), {})
        self.assertFalse(pending.samples)

    def test_snapshots_survive_refresh_and_archive_restore(self):
        source = EltdxSource()
        source.session.history.loaded.set()
        source.session.history.dates = (NOW.date(), None)
        samples = [quote(11, 35), quote(13, 0, 30), quote(13, 1, 55)]

        def get(url, **kwargs):
            if "ulist.np" in url:
                return {"rc": 0, "data": {"diff": [samples.pop(0)]}}
            return flow(
                "000001" if "secid2" in url else "000300",
                [("11:30", 10), ("13:01", 7), ("13:02", 3)],
            )

        with (
            patch.object(http, "get_json", side_effect=get),
            patch("ashboard.sources.eltdx.datetime", wraps=datetime) as clock,
        ):
            clock.now.return_value = NOW
            first = source._funding()
            assert first and first.funding
            source.queries.archive.append(
                [FundingSeries(trade_date=NOW.date(), points=first.funding.points)]
            )
            source.session.last_funding = Funding()
            source._funding()
            third = source._funding()
        assert third and third.funding
        self.assertEqual(
            [
                p.index_orders["sh000001"].sampled_at
                for p in third.funding.points
                if p.index_orders
            ],
            [41400, 46830, 46915],
        )
        self.assertIsNone(first.funding.points[1].index_orders)
