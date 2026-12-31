from dataclasses import replace
from datetime import date, datetime, timedelta
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from eltdx.models.kline import KlineBar

from ashboard.cache_utils import SingleFlightCache
from ashboard.calendar import SHANGHAI
from ashboard.intraday import series_delta
from ashboard.models import EtfActivity, EtfHit, EtfProduct, SecurityRef
from ashboard.sources import etf
from ashboard.sources.etf import broad_etfs, summarize, volume_hits
from tests.metric_samples import expect_lookups


def bar(day: date, minute: int, amount: float) -> KlineBar:
    clock = minute + (571 if minute < 120 else 661)
    if clock == 690:
        clock = 780
    stamp = datetime(
        day.year, day.month, day.day, clock // 60, clock % 60, tzinfo=SHANGHAI
    )
    return KlineBar(
        stamp, 1, 1, 1, 1, 1000, 1000, 1000, 1000, 1000, 0, 0, 0, 2, amount, 0, 0, 0, 0
    )


class EtfTests(TestCase):
    def test_broad_funds_refresh_daily_by_scale_and_exchange_membership(self):
        day = date(2026, 12, 14)
        names = {
            "sh510300": "沪深300ETF",
            "sh588060": "科创50ETF",
            "sz159999": "指数增强ETF",
        }
        with (
            patch.object(etf, "_broad", SingleFlightCache("etf_broad", 1)),
            patch.object(etf, "catalog", return_value=names),
            patch.object(etf.market_pools.tdx, "borrow") as tdx,
        ):
            lookup = tdx.return_value.__enter__.return_value.helpers.index_etfs
            star = SimpleNamespace(full_code="sh588060", scale_yuan=4_999_999_999)
            unlisted = SimpleNamespace(full_code="sh999999", scale_yuan=20_000_000_000)
            products = {
                "000300": [
                    SimpleNamespace(full_code="sh510300", scale_yuan=5_000_000_000),
                    SimpleNamespace(full_code="sz159999", scale_yuan=20_000_000_000),
                ],
                "000688": [star],
            }
            lookup.side_effect = lambda index, *, refresh: SimpleNamespace(
                rows=products.get(index, [unlisted])
            )
            hs300 = EtfProduct(name="沪深300ETF", benchmark="沪深300")
            self.assertEqual(broad_etfs(day), {"sh510300": hs300})
            star.scale_yuan = 5_000_000_000
            self.assertEqual(broad_etfs(day), {"sh510300": hs300})
            self.assertCountEqual(
                [c.args[0] for c in lookup.call_args_list],
                [
                    "000300",
                    "000905",
                    "000852",
                    "000016",
                    "000688",
                    "399006",
                    "000510",
                    "399673",
                ],
            )
            self.assertTrue(all(c.kwargs["refresh"] for c in lookup.call_args_list))
            self.assertEqual(
                broad_etfs(day + timedelta(days=1)),
                {
                    "sh510300": hs300,
                    "sh588060": EtfProduct(name="科创50ETF", benchmark="科创50"),
                },
            )

    def test_sync_counts_distinct_episode_starts_once_until_reset(self):
        def fund(code, starts):
            return EtfActivity(
                target=SecurityRef(symbol=code, name=code, kind="etf"),
                latest=125,
                hits=[
                    EtfHit(index=i, minutes=1, amount=10, minimum=10, ratio=5)
                    for i in starts
                ],
            )

        rows = [
            fund("a", [0, 2, 3, 10, 11, 12, 119, 122]),
            fund("b", [1, 11, 120, 122]),
            fund("c", [3, 13, 120, 122]),
            fund("d", [4]),
        ]
        roster = {
            s: EtfProduct(name=s, benchmark="沪深300" if s != "c" else "中证500")
            for s in "abcd"
        }
        events = etf.synchronous_volume(rows, roster)
        self.assertEqual(
            [(item.index, item.end) for item in events], [(3, 4), (122, 124)]
        )
        self.assertEqual(events[0].starts, {"a": 2, "b": 1, "c": 3})
        self.assertEqual(events[0].benchmarks, ["中证500", "沪深300"])

    def test_missing_volume_does_not_become_a_zero_volume_minute(self):
        now = datetime(2026, 12, 14, 10, tzinfo=SHANGHAI)
        day = now.date()
        rows = [replace(bar(day, 0, 10), volume_lots=None), bar(day, 1, 20)]
        with self.assertLogs(etf.log, level="WARNING"):
            data = summarize(rows, day, now, symbol="sh510300")
        self.assertEqual([point.index for point in data.points], [1])

    def test_invalid_open_does_not_invent_a_price_or_drop_first_minute(self):
        now = datetime(2026, 12, 14, 10, tzinfo=SHANGHAI)
        day = now.date()
        for price in (0, float("nan"), float("inf")):
            with self.subTest(price=price):
                rows = [replace(bar(day, 0, 10), open=price)]
                data = summarize(rows, day, now, symbol="sh510300")
                self.assertNotIn("opening", data.model_dump())
                self.assertEqual(data.points[0].amount, 10)

    def test_completed_only_alias_and_refresh(self):
        now = datetime(2026, 12, 14, 11, 30, 5, tzinfo=SHANGHAI)
        day = now.date()
        rows = [bar(day, i, i) for i in range(121)]
        morning = summarize(rows, day, now, symbol="sh510300")
        assert morning.opening
        self.assertEqual(
            morning.opening.model_dump(),
            {"time": "09:30", "price": 1, "high": 1, "low": 1},
        )
        self.assertEqual(morning.points[0].index, 0)
        self.assertEqual(len(morning.points), 120)
        self.assertEqual(morning.points[-1].index, 119)
        self.assertEqual(morning.means, [])
        self.assertIsNone(morning.floor)
        self.assertEqual(volume_hits(morning), [])
        updated = summarize(
            [bar(day, 119, 999), bar(day, 120, 33)],
            day,
            now.replace(hour=13, minute=1),
            morning,
            symbol="sh510300",
        )
        self.assertEqual(updated.opening, morning.opening)
        self.assertEqual(len(updated.points), 121)
        self.assertEqual(updated.points[119].amount, 999)
        self.assertEqual(updated.points[120].amount, 33)

    def test_etf_requests_share_catalog_and_refresh_only_the_tail(self):
        expect_lookups(self, "etf_series", memory=2, load=3, refresh=1)
        now = datetime(2026, 12, 14, 9, 31, tzinfo=SHANGHAI)
        day = now.date()
        symbol = "sh510300"
        with (
            patch.object(etf, "_catalog", SingleFlightCache("etf_catalog", 1)),
            patch.object(etf, "_cache", SingleFlightCache("etf_series", 2)),
            patch.object(etf, "datetime", wraps=datetime) as clock,
            patch("ashboard.cache_utils.monotonic", return_value=0) as elapsed,
            patch.object(etf.market_pools.mac, "borrow") as mac,
            patch.object(etf.market_pools.tdx, "borrow") as tdx,
        ):
            clock.now.return_value = now
            names = mac.return_value.__enter__.return_value.get_stock_quotes_list
            names.return_value = [
                SimpleNamespace(market=1, code="510300", name="沪深300")
            ]
            bars = tdx.return_value.__enter__.return_value.bars.get
            bars.return_value = {symbol: SimpleNamespace(bars=[bar(day, 0, 10)])}
            first = etf.etf_days(day, [symbol, symbol, "sz159999"], False)
            self.assertEqual(list(first), [symbol])
            self.assertEqual(first[symbol].points[0].amount, 10)
            pages = bars.call_count
            self.assertGreater(pages, 1)
            self.assertIs(etf.etf_days(day, [symbol], False)[symbol], first[symbol])
            self.assertEqual(bars.call_count, pages)
            elapsed.return_value = 60
            clock.now.return_value = now.replace(minute=32)
            bars.return_value = {
                symbol: SimpleNamespace(bars=[bar(day, 0, 20), bar(day, 1, 30)])
            }
            revised = etf.etf_days(day, [symbol], False)[symbol]
            self.assertEqual([p.amount for p in revised.points], [20, 30])
            self.assertEqual(first[symbol].points[0].amount, 10)
            self.assertEqual(bars.call_args.kwargs["count"], 3)
            self.assertEqual(bars.call_count, pages + 1)
            names.assert_called_once()
            with patch.object(etf, "historical_offset", return_value=0) as offset:
                reviewed = etf.etf_days(day, [symbol], True)[symbol]
            offset.assert_called_once()
            self.assertEqual(reviewed.points, revised.points)
            self.assertIs(etf.etf_days(day, [symbol], False)[symbol], revised)
            elapsed.return_value = 120
            bars.reset_mock()
            with patch.object(etf, "historical_offset", return_value=0):
                etf.etf_days(day, [symbol], True)
            self.assertEqual(bars.call_count, pages)

    def test_complete_history_only(self):
        now = datetime(2026, 12, 14, 15, 0, tzinfo=SHANGHAI)
        day = now.date()
        rows = [
            bar(day - timedelta(days=n), i, n + i)
            for n in range(1, 13)
            for i in range(240)
        ]
        rows.pop(0)
        data = summarize(rows, day, now, symbol="sh510300")
        self.assertEqual(len(data.means), 240)
        self.assertEqual(data.means[0], 6.5)
        self.assertEqual(data.means[-1], 245.5)
        self.assertEqual(data.floor, 10_000_000)
        self.assertEqual(data.points, [])

    def test_percentile_uses_full_history_and_survives_tail_refresh(self):
        now = datetime(2026, 12, 14, 15, 0, tzinfo=SHANGHAI)
        day = now.date()
        rows = [
            bar(day - timedelta(days=n), i, i * 1_000_000)
            for n in range(1, 11)
            for i in range(240)
        ]
        partial = summarize(rows[:-1], day, now, symbol="sh510300")
        self.assertIsNone(partial.floor)
        complete = summarize(rows, day, now, symbol="sh510300")
        self.assertEqual(complete.floor, 227_050_000)
        warm = summarize(
            [bar(day, 0, 300_000_000)], day, now, complete, symbol="sh510300"
        )
        self.assertEqual(warm.floor, complete.floor)
        self.assertIsNone(volume_hits(warm)[0].ratio)

    def test_volume_requires_both_a_strict_minute_floor_and_five_times_the_sum(self):
        now = datetime(2026, 12, 14, 10, tzinfo=SHANGHAI)
        day = now.date()
        for amounts, qualifies in [
            ((10_000_000, 15_000_000, 20_000_000), False),
            ((10_000_001, 15_000_000, 19_999_998), False),
            ((10_000_001, 15_000_000, 19_999_999), True),
        ]:
            with self.subTest(amounts=amounts):
                data = summarize(
                    [bar(day, i, value) for i, value in enumerate(amounts)],
                    day,
                    now,
                    symbol="sh510300",
                )
                data.floor = 10_000_000
                data.means = [4_000_000.0, 4_000_000.0, 1_000_000.0] + [0.0] * 237
                self.assertEqual(
                    [hit.index for hit in volume_hits(data)], [2] if qualifies else []
                )

    def test_volume_window_follows_trading_minutes_and_resets_after_a_gap(self):
        now = datetime(2026, 12, 14, 15, 0, tzinfo=SHANGHAI)
        day = now.date()
        amounts = {
            0: 15,
            1: 16,
            2: 14,
            3: 10,
            4: 30,
            5: 30,
            6: 30,
            118: 14,
            119: 14,
            120: 17,
            122: 15,
        }
        data = summarize(
            [bar(day, i, amount * 1_000_000) for i, amount in amounts.items()],
            day,
            now,
            symbol="sh510300",
        )
        data.means = [3_000_000] * 240
        data.floor = 10_000_000
        hits = volume_hits(data)
        self.assertEqual(
            [(hit.index, hit.minutes) for hit in hits],
            [(0, 1), (1, 2), (2, 3), (6, 3), (120, 3), (122, 1)],
        )
        self.assertEqual(hits[2].minimum, 14_000_000)
        self.assertEqual(hits[2].amount, 45_000_000)
        self.assertEqual(hits[2].ratio, 5)

        filled = summarize([bar(day, 121, 0)], day, now, data, symbol=data.symbol)
        self.assertEqual(volume_hits(filled, data, hits), volume_hits(filled))
        self.assertNotIn(122, [hit.index for hit in volume_hits(filled)])
        for change in ({"floor": 31_000_000}, {"means": [9_000_000.0] * 240}):
            revised = data.model_copy(update=change)
            self.assertEqual(volume_hits(revised, data, hits), volume_hits(revised))

    def test_series_delta_checks_retained_minutes_and_means_without_mutating_cache(
        self,
    ):
        now = datetime(2026, 12, 14, 10, 0, tzinfo=SHANGHAI)
        day = now.date()
        cached = summarize(
            [bar(day, 0, 1), bar(day, 1, 2)], day, now, symbol="sh510300"
        )
        cached.means = [1.0] * 240
        first = series_delta(cached, None)
        self.assertIsNone(cached.cursor)
        updated = summarize(
            [bar(day, 1, 3), bar(day, 2, 4)], day, now, cached, symbol="sh510300"
        )
        delta = series_delta(updated, first.cursor)
        self.assertEqual(delta.replace_from, 1)
        self.assertEqual(delta.means, [])
        self.assertEqual([p.amount for p in delta.points], [3, 4])
        self.assertEqual(len(updated.means), 240)
        self.assertEqual(len(updated.points), 3)
        self.assertIsNone(
            series_delta(
                updated.model_copy(update={"symbol": "sh510050"}), first.cursor
            ).replace_from
        )
        updated.means = [2.0] * 240
        revised = series_delta(updated, first.cursor)
        self.assertIsNone(revised.replace_from)
        self.assertEqual(revised.means, updated.means)
        updated.points[0].amount = 5
        self.assertIsNone(series_delta(updated, revised.cursor).replace_from)
