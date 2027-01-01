import asyncio
import struct
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import date, datetime, timedelta
from time import monotonic, sleep
from types import SimpleNamespace
from typing import cast
from unittest.mock import Mock, patch
from zoneinfo import ZoneInfo

from eltdx import MacClient, TdxClient
from eltdx.exceptions import ProtocolError, TransportError
from eltdx.mac.commands import KlineOffsetCmd
from eltdx.mac.models import MacQuoteField, MacTickChart
from eltdx.models.minute import MinuteSeries
from eltdx.models.quote import CategoryQuoteRecord

from ashboard.api import charts
from ashboard.cache_utils import SingleFlightCache
from ashboard.metrics import PoolUsage, upstream_op
from ashboard.models import (
    Anomalies,
    Feed,
    IndexFunding,
    IndexPricePoint,
    IndexPriceSeries,
    IndexRead,
    Observation,
    Quote,
    TurnoverSeries,
    UpDownCount,
)
from ashboard.scheduler import Collector
from ashboard.service import MarketService
from ashboard.sources.clients import ClientPool, _MacConnection
from ashboard.sources.clients import MacClient as CheckedMacClient
from ashboard.sources.eltdx import EltdxSource
from ashboard.sources.minute_bars import MinuteBars
from ashboard.sources.quotes import (
    domestic_charts,
    index_funding,
    read_index_ticks,
)
from ashboard.sources.rankings import rank_quotes
from ashboard.sources.totals import (
    BREADTH_INDEXES,
    LIMIT_INDEXES,
    breadth_counts,
    limit_points,
    market_feed,
    percent_distribution,
)
from ashboard.sources.unusual import EventWindow
from tests.metric_samples import (
    cache_waiter,
    expect_lookups,
    expect_metric,
    expect_upstream,
)

SHANGHAI = ZoneInfo("Asia/Shanghai")
NOW = datetime(2026, 12, 11, 10, 15, tzinfo=SHANGHAI)


class MacAffinityTests(unittest.TestCase):
    def setUp(self):
        self.pool = ClientPool(
            lambda: CheckedMacClient(hosts=["primary", "mirror"]), limit=3
        )
        self.addCleanup(self.pool.release)
        self.enterContext(patch.object(_MacConnection, "connect"))
        self.execute = self.enterContext(patch.object(_MacConnection, "execute"))

    def read_chart(self, client: MacClient):
        self.execute.return_value = SimpleNamespace(market=1, code="000001")
        read_index_ticks(client, "sh000001", NOW.date())

    def test_collectors_prefer_their_own_connection_even_on_the_same_node(self):
        with self.pool.borrow("anomalies") as events:
            self.execute.return_value = []
            EventWindow().read(events, NOW.date(), NOW, closed=False)
            with self.pool.borrow("index charts") as charts:
                self.read_chart(charts)
        with self.pool.borrow("index charts") as next_chart:
            self.assertIs(next_chart, charts)
        with self.pool.borrow("anomalies") as next_events:
            self.assertIs(next_events, events)
        with self.pool.borrow("rankings") as shared:
            self.assertIs(shared, events)
        self.pool.release("index charts")
        with self.pool.borrow("index charts") as restarted:
            self.assertIs(restarted, events)

    def test_busy_connection_uses_spare_capacity_then_accepts_full_pool_fallback(self):
        expect_metric(self, "mac_node_connections_total", 2, node="2", result="success")
        with self.pool.borrow("rankings") as primary:
            primary.connect()
            with self.pool.borrow("index charts") as charts:
                assert isinstance(charts, CheckedMacClient)
                charts._host_index = 1
                self.read_chart(charts)
        with self.pool.borrow("index charts") as busy:
            self.assertIs(busy, charts)
            with self.pool.borrow("index charts") as spare:
                self.assertIsNot(spare, primary)
                assert isinstance(spare, CheckedMacClient)
                self.assertIsNone(spare._conn)
                spare.connect()
                self.assertEqual(spare.host, "mirror")
                with self.pool.borrow("index charts") as fallback:
                    self.assertIs(fallback, primary)
                    self.assertEqual(self.pool.occupancy(), PoolUsage(3, 3, 0))
                    self.read_chart(fallback)
        with self.pool.borrow("index charts") as selected:
            self.assertIs(selected, primary)

    def test_invalid_retry_reconnects_to_last_successful_node(self):
        with self.pool.borrow("index charts") as charts:
            self.read_chart(charts)
        with self.pool.borrow("index charts") as retry:
            self.execute.side_effect = [
                TransportError("primary"),
                SimpleNamespace(market=0, code="399001"),
            ]
            with self.assertRaises(ProtocolError):
                self.read_chart(retry)
            self.assertEqual(retry.host, "mirror")
        self.execute.side_effect = None
        with self.pool.borrow("index charts") as recovered:
            self.assertIs(recovered, charts)
            self.read_chart(recovered)
            self.assertEqual(recovered.host, "primary")

    def test_other_borrower_failover_does_not_move_chart_preference(self):
        with self.pool.borrow("index charts") as charts:
            self.read_chart(charts)
        with self.pool.borrow() as history:
            self.assertIs(history, charts)
            self.execute.side_effect = [TransportError("primary"), []]
            history._execute(KlineOffsetCmd(0, 1))
            self.assertEqual(history.host, "mirror")
        self.execute.side_effect = None
        with self.pool.borrow("index charts") as restored:
            self.read_chart(restored)
            self.assertEqual(restored.host, "primary")
            self.execute.side_effect = [
                TransportError("primary"),
                SimpleNamespace(market=1, code="000001"),
            ]
            self.read_chart(restored)
            self.assertEqual(restored.host, "mirror")
        with self.pool.borrow() as busy:
            self.assertIs(busy, restored)
            with self.pool.borrow("index charts") as next_chart:
                self.assertIs(next_chart, history)


class MarketFeedTests(unittest.TestCase):
    def test_shared_transport_survives_until_the_last_borrower_returns(self):
        source = EltdxSource()
        with patch.object(TdxClient, "from_hosts") as factory:
            with source.pools.tdx.borrow("index charts") as first:
                with source.pools.tdx.borrow("breadth counts") as second:
                    self.assertIs(first, second)
            factory.assert_called_once_with(timeout=3, pool_size=6, probe_hosts=False)
            source.release_client("index charts")
            with source.pools.tdx.borrow() as distribution:
                self.assertIs(distribution, first)
                source.release_client("breadth counts")
                factory.return_value.close.assert_not_called()
            factory.return_value.close.assert_called_once()

    def test_mac_borrowers_are_exclusive_and_reuse_idle_clients(self):
        source = EltdxSource()
        first, second = Mock(), Mock()
        with patch.object(source.pools.mac, "_factory", side_effect=[first, second]):
            with source.pools.mac.borrow("rankings") as ranking:
                with source.pools.mac.borrow("index charts") as chart:
                    self.assertIsNot(ranking, chart)
                with source.pools.mac.borrow() as history:
                    self.assertIs(history, chart)
                source.close()
                second.close.assert_called_once()
                first.close.assert_not_called()
            first.close.assert_called_once()

    def test_mac_pool_counts_queued_borrowers_until_release(self):
        pool = ClientPool[MacClient](lambda: Mock(), limit=1)

        expect_metric(
            self, "mac_pool_borrows_total", 1, op="rankings", result="immediate"
        )
        expect_metric(
            self, "mac_pool_borrows_total", 1, op="anomalies", result="waited"
        )
        expect_metric(self, "mac_pool_wait_duration_seconds_count", 1, op="anomalies")
        expect_metric(self, "mac_pool_wait_duration_seconds_count", 0, op="rankings")

        def borrow():
            with upstream_op("anomalies"), pool.borrow():
                return pool.occupancy()

        with ThreadPoolExecutor(max_workers=1) as worker:
            with upstream_op("rankings"), pool.borrow():
                self.assertEqual(pool.occupancy(), PoolUsage(1, 1, 0))
                waiting = worker.submit(borrow)
                deadline = monotonic() + 1
                while pool.occupancy() == PoolUsage(1, 1, 0) and monotonic() < deadline:
                    sleep(0.001)
                self.assertEqual(pool.occupancy(), PoolUsage(1, 1, 1))
            self.assertEqual(waiting.result(timeout=1), PoolUsage(1, 1, 0))
        self.assertEqual(pool.occupancy(), PoolUsage(1))

    def test_mac_pool_discards_exclusive_client_after_exception(self):
        first, second = Mock(), Mock()
        pool = ClientPool[MacClient](
            cast(Mock, Mock(side_effect=[first, second])), limit=2
        )
        with self.assertRaises(ValueError):
            with pool.borrow("anomalies"):
                raise ValueError("hour must be in 0..23")
        first.close.assert_called_once()
        with pool.borrow("anomalies") as borrowed:
            self.assertIs(borrowed, second)
        pool.release()
        second.close.assert_called_once()

    def test_mac_client_fails_over_on_setup_timeout_and_method_mismatch(self):
        def frame(msg_id: int, body: bytes) -> bytes:
            header = struct.pack(
                "<IIIHH", 7654321, 0, msg_id << 16, len(body), len(body)
            )
            return header + body

        setup_replies = [
            frame(0x000D, b"ok"),
            frame(0x000D, b"ok"),
            frame(0x0FDB, b"ok"),
        ]

        class FakeSocket:
            def __init__(self, responses: list[bytes | Exception]) -> None:
                self._responses = list(responses)
                self._buf = bytearray()
                self.closed = False

            def settimeout(self, value: float | None) -> None:
                pass

            def connect(self, address: tuple[str, int]) -> None:
                pass

            def sendall(self, data: bytes) -> None:
                item = self._responses.pop(0)
                if isinstance(item, Exception):
                    raise item
                self._buf.extend(item)

            def recv(self, bufsize: int) -> bytes:
                if not self._buf:
                    item = self._responses.pop(0)
                    if isinstance(item, Exception):
                        raise item
                    self._buf.extend(item)
                chunk = bytes(self._buf[:bufsize])
                del self._buf[:bufsize]
                return chunk

            def close(self) -> None:
                self.closed = True

        # 1st host times out during setup; 2nd returns mismatched MSG_ID; 3rd succeeds.
        sockets = [
            FakeSocket([setup_replies[0], TimeoutError("setup timed out")]),
            FakeSocket([*setup_replies, frame(0x1237, b"\x00\x00")]),
            FakeSocket(
                [
                    *setup_replies,
                    frame(
                        KlineOffsetCmd.MSG_ID,
                        struct.pack(">I", 1) + struct.pack("<I", 2),
                    ),
                ]
            ),
        ]
        created: list[FakeSocket] = []

        def factory(_family: int, _type: int) -> FakeSocket:
            sock = sockets.pop(0)
            created.append(sock)
            return sock

        client = CheckedMacClient(
            hosts=["10.0.0.1", "10.0.0.2", "10.0.0.3"],
            timeout=1.0,
            socket_factory=factory,
        )
        expect_upstream(self, "mac", "index_charts", success=1, error=1)
        expect_metric(self, "mac_node_connections_total", 1, node="1", result="error")
        expect_metric(self, "mac_node_connections_total", 1, node="2", result="success")
        expect_metric(self, "mac_node_connections_total", 1, node="3", result="success")
        for node, result in (("2", "error"), ("3", "success")):
            labels = dict(op="index_charts", node=node)
            expect_metric(self, "mac_node_requests_total", 1, result=result, **labels)
            expect_metric(self, "mac_node_request_duration_seconds_count", 1, **labels)
        with upstream_op("index_charts"):
            info = client.get_kline_offset(0, 1)
        self.assertEqual((info.total, info.returned), (1, 2))
        self.assertEqual(len(created), 3)
        self.assertTrue(created[0].closed)
        self.assertTrue(created[1].closed)
        self.assertFalse(created[2].closed)
        client.close()
        self.assertTrue(created[2].closed)

    def test_mac_client_closes_failed_retry_without_replaying_again(self):
        client = CheckedMacClient(hosts=["10.0.0.1", "10.0.0.2"], timeout=1.0)
        first, second = Mock(), Mock()
        first.execute.side_effect = TransportError("first host")
        second.execute.side_effect = TransportError("second host")
        client._conn = first

        with patch.object(
            CheckedMacClient,
            "connect",
            side_effect=lambda: setattr(client, "_conn", second),
        ) as reconnect:
            with self.assertRaisesRegex(TransportError, "second host"):
                client._execute(KlineOffsetCmd(0, 1))
        reconnect.assert_called_once()
        first.close.assert_called_once()
        second.close.assert_called_once()
        self.assertIsNone(client._conn)

    def test_mac_client_closes_connection_on_parse_error(self):
        client = CheckedMacClient(hosts=["10.0.0.1"], timeout=1.0)
        conn = Mock()
        conn.execute.side_effect = ValueError("hour must be in 0..23")
        client._conn = conn
        with self.assertRaises(ValueError):
            client._execute(KlineOffsetCmd(0, 1))
        conn.close.assert_called_once()
        self.assertIsNone(client._conn)

    def test_read_index_ticks_rejects_mismatched_symbol_and_closes_client(self):
        mac = Mock(spec=MacClient)
        mac.get_tick_chart.return_value = MacTickChart(
            market=1,
            code="000001",
            name="上证指数",
            pre_close=3578.0,
            open=3577.0,
            high=3585.0,
            low=3568.0,
            close=3575.0,
            vol=100,
            amount=1000.0,
            turnover=0.0,
            avg=3590.0,
            charts=[],
        )
        with self.assertRaises(ProtocolError):
            read_index_ticks(mac, "sz399001", date(2026, 12, 24))
        mac.close.assert_called_once()

    def test_index_funding_rejects_corrupted_market_rows_and_closes_client(self):
        mac = Mock(spec=MacClient)
        mac.get_stock_quotes.return_value = [
            MacQuoteField(309, "000000", "", {"main_net_amount": 1.0})
        ]
        self.assertEqual(index_funding(mac), {})
        mac.close.assert_called_once()

    def test_undated_feeds_publish_only_for_the_current_session(self):
        source = EltdxSource()
        source.session.history.loaded.set()
        with (
            patch("ashboard.sources.eltdx.datetime", wraps=datetime) as clock,
            patch("ashboard.sources.session.datetime", clock),
            patch.object(source, "_index_quotes", return_value=Observation()),
            patch.object(source, "_index_funding", return_value=Observation()),
            patch.object(source, "_breadth_counts", return_value=Observation()),
        ):
            collectors = source.collectors()
            for name in (
                "index quotes",
                "index funding",
                "breadth counts",
            ):
                read = collectors[name].read
                clock.now.return_value = NOW.replace(hour=9, minute=15)
                source.session.history.dates = (NOW.date() - timedelta(days=1), None)
                self.assertIsNone(read())
                source.session.history.dates = (NOW.date(), None)
                for hour, minute in ((9, 15), (9, 27), (10, 0)):
                    clock.now.return_value = NOW.replace(hour=hour, minute=minute)
                    update = read()
                    assert update is not None
                    self.assertEqual(update.trade_date, NOW.date())

    def test_index_auction_uses_previous_close_only_for_zero_prices(self):
        source = EltdxSource()
        source.session.history.loaded.set()
        source.session.history.dates = (NOW.date(), None)
        rows = [
            SimpleNamespace(
                full_code="sh000001", last_price=3628.82, pre_close_price=3629.10
            ),
            SimpleNamespace(
                full_code="sz399001", last_price=0, pre_close_price=10684.36
            ),
        ]
        client = SimpleNamespace(
            quotes=SimpleNamespace(get_snapshots=lambda *_a, **_kw: rows)
        )
        source.pools.tdx = ClientPool(lambda: cast(TdxClient, client))
        with (
            patch("ashboard.sources.eltdx.datetime", wraps=datetime) as clock,
            patch("ashboard.sources.session.datetime", clock),
        ):
            clock.now.return_value = NOW.replace(hour=9, minute=15)
            collectors = source.collectors()
            quotes = collectors["index quotes"]
            self.assertEqual(quotes.interval, 5)
            self.assertEqual(collectors["breadth counts"].interval, 5)
            update = quotes.read()
            assert update is not None
            sh, sz = update.quotes
            self.assertEqual(sh.price, 3628.82)
            assert sh.change is not None
            self.assertAlmostEqual(sh.change, -0.28)
            self.assertEqual((sz.price, sz.change_pct), (10684.36, 0))
            clock.now.return_value = NOW.replace(hour=9, minute=25, second=15)
            rows[1].last_price = 10753.41
            update = quotes.read()
            assert update is not None
            self.assertEqual(update.quotes[1].price, 10753.41)

    def test_missing_market_history_sets_dependent_feed_statuses(self):
        for bars, status in ((None, "unavailable"), ([], "closed")):
            with self.subTest(bars=bars):
                source = EltdxSource()
                source.pools.tdx = ClientPool(lambda: cast(TdxClient, object()))
                with (
                    patch.object(source.session.minute_bars, "read", return_value=bars),
                    patch("ashboard.sources.eltdx.datetime", wraps=datetime) as clock,
                ):
                    clock.now.return_value = NOW
                    source._market_history()
                    anomalies = source._anomalies()
                    funding = source._funding()
                assert anomalies is not None and anomalies.anomalies is not None
                assert funding is not None and funding.funding is not None
                self.assertEqual(anomalies.anomalies.feed.state, status)
                self.assertEqual(funding.funding.state.feed.state, status)

    def test_failed_history_refresh_preserves_session_for_dependent_feeds(self):
        source = EltdxSource()
        client = Mock()
        source.pools.tdx = ClientPool(lambda: client)
        source.pools.mac = ClientPool(lambda: cast(MacClient, object()))
        bar = SimpleNamespace(time=NOW, up_count=1, down_count=2, amount=100.0)
        with (
            patch.object(source.session.minute_bars, "read", side_effect=[[bar], None]),
            patch.object(
                source.session.events, "read", return_value=(Anomalies(), [], [])
            ) as events,
            patch(
                "ashboard.sources.eltdx.read_dashboard_flow", return_value=None
            ) as funding,
            patch("ashboard.sources.eltdx.datetime", wraps=datetime) as clock,
        ):
            clock.now.return_value = NOW
            result = source._market_history()
            assert result.breadth_points is not None
            (point,) = result.breadth_points
            self.assertEqual(point.movers, UpDownCount(up=1, down=2))
            client.minutes.today.assert_not_called()
            source._market_history()
            source._anomalies()
            source._funding()
        self.assertEqual(events.call_args.args[1], NOW.date())
        self.assertEqual(funding.call_args.args[0], NOW.date())

    def test_undated_feeds_wait_for_the_first_dated_bar(self):
        source = EltdxSource()
        monday = (NOW + timedelta(days=3)).replace(hour=9, minute=15)
        bars = [SimpleNamespace(time=NOW, amount=100, up_count=1, down_count=2)]
        with (
            patch.object(TdxClient, "from_hosts") as factory,
            patch.object(source.session.minute_bars, "read", return_value=bars),
            patch("ashboard.sources.eltdx.datetime", wraps=datetime) as clock,
            patch("ashboard.sources.session.datetime", clock),
        ):
            clock.now.return_value = monday
            self.assertEqual(source._market_history().trade_date, date(2026, 12, 11))
            clock.now.return_value = monday.replace(minute=30)
            with patch.object(source, "_index_funding", return_value=Observation()):
                self.assertIsNone(source.collectors()["index funding"].read())
            first = monday.replace(minute=31)
            clock.now.return_value = first
            bars.append(SimpleNamespace(time=first, amount=7, up_count=3, down_count=4))
            update = source._market_history()
            self.assertEqual(update.trade_date, date(2026, 12, 14))
            self.assertEqual(update.phase, "open")
            factory.return_value.auctions.series.assert_not_called()

    def test_mac_timestamps_allow_small_skew_but_skip_previous_close(self):
        source = EltdxSource()
        source.session.history.loaded.set()
        source.session.history.dates = (NOW.date(), None)
        source.pools.tdx = ClientPool(lambda: Mock())
        source.pools.mac = ClientPool[MacClient](lambda: Mock(), limit=4)
        with (
            patch("ashboard.sources.eltdx.datetime", wraps=datetime) as clock,
            patch.object(source.session.events, "read") as events,
        ):
            clock.now.return_value = NOW
            events.return_value = (
                Anomalies(feed=Feed(as_of=NOW + timedelta(seconds=2))),
                [],
                [],
            )
            self.assertIsNotNone(source._anomalies())
            events.return_value = (
                Anomalies(feed=Feed(as_of=NOW.replace(hour=15))),
                [],
                [],
            )
            self.assertIsNone(source._anomalies())

    def test_market_feed_uses_observation_timestamp(self):
        fresh = NOW - timedelta(minutes=1)
        stale = NOW - timedelta(minutes=5)
        for now, observed, status in (
            (NOW, fresh, "live"),
            (NOW, stale, "delayed"),
            (NOW, None, "partial"),
            (NOW, stale - timedelta(days=1), "delayed"),
            (NOW.replace(hour=12), stale, "closed"),
        ):
            with self.subTest(now=now, observed=observed):
                feed = market_feed(now, observed)
                self.assertEqual(feed.state, status)
                self.assertEqual(feed.as_of, observed)

    def test_limit_points_require_three_aligned_boards(self):
        series = {
            symbol: cast(
                MinuteSeries,
                SimpleNamespace(
                    points=[
                        SimpleNamespace(time_label="09:31", price=up, avg_price=down),
                        SimpleNamespace(time_label=stamp, price=3, avg_price=1),
                    ]
                ),
            )
            for symbol, up, down, stamp in zip(
                LIMIT_INDEXES, [7, 1, 0.01], [9, 0.01, 1], ["09:32", "09:32", "09:33"]
            )
        }
        self.assertEqual(limit_points(series), {"09:31": UpDownCount(up=8, down=10)})
        series.pop(LIMIT_INDEXES[0])
        self.assertEqual(limit_points(series), {})

    def test_zero_breadth_is_missing_during_auction_only(self):
        client = Mock()
        client.quotes.legacy.return_value = [
            SimpleNamespace(
                code=key[2:], high_price=1, last_price=0, open_price=0, low_price=0
            )
            for key in (*BREADTH_INDEXES, *LIMIT_INDEXES)
        ]
        with self.assertNoLogs("ashboard.sources.totals", "WARNING"):
            self.assertIsNone(breadth_counts(client, NOW.replace(hour=9, minute=15)))
        with self.assertLogs("ashboard.sources.totals", "WARNING"):
            self.assertIsNone(breadth_counts(client, NOW))

    def test_breadth_sums_all_three_boards_and_requires_each(self):
        source = EltdxSource()
        rows = [
            SimpleNamespace(
                code="880035", last_price=30, open_price=12, low_price=3, high_price=45
            ),
            SimpleNamespace(
                code="880015",
                last_price=100,
                open_price=70,
                low_price=11,
                high_price=181,
            ),
            SimpleNamespace(
                code="880045", last_price=10, open_price=8, low_price=2, high_price=20
            ),
        ]
        rows.extend(
            SimpleNamespace(code=key[2:], last_price=up, open_price=down)
            for key, up, down in zip(LIMIT_INDEXES, [41, 5, 1], [20, 1, 1])
        )
        client = SimpleNamespace(quotes=SimpleNamespace(legacy=lambda codes: rows))
        source.pools.tdx = ClientPool(lambda: cast(TdxClient, client))
        result = source._breadth_counts()
        assert result is not None and result.breadth is not None
        counts = result.breadth
        self.assertEqual(
            (counts.movers, counts.flat), (UpDownCount(up=140, down=90), 16)
        )
        self.assertEqual(counts.limits, UpDownCount(up=47, down=22))
        last = rows.pop()
        with self.assertLogs("ashboard.sources.totals", "WARNING"):
            self.assertIsNone(source._breadth_counts())
        rows.append(last)
        rows.pop(0)
        self.assertIsNone(source._breadth_counts())

    def test_distribution_statistics_include_flat_and_overflow_quotes(self):
        rows = [
            SimpleNamespace(
                market_id=market,
                pre_close_price=100,
                last_price=close,
                total_hand=vol,
                open_amount=0,
            )
            for market, close, vol in [
                (1, 85, 1),
                (1, 100, 1),
                (1, 100.5, 1),
                (1, 125.5, 1),
                (1, 150, 0),
                (2, 130, 2),
            ]
        ]
        quotes = cast(list[CategoryQuoteRecord], rows)
        result = percent_distribution(quotes, Feed())
        self.assertEqual(sum(bucket.count for bucket in result.bins), 4)
        assert result.stats is not None
        self.assertEqual(result.stats.mean_pct, 2.75)
        self.assertEqual(result.stats.median_pct, 0.25)
        self.assertIsNone(percent_distribution(quotes[-1:], Feed()).stats)
        rows[-2].open_amount = 100
        with_open_amount = percent_distribution(quotes, Feed())
        self.assertEqual(sum(bucket.count for bucket in with_open_amount.bins), 5)

    def test_rank_requires_speed_and_uses_optional_turnover_percentage(self):
        rows = [
            MacQuoteField(1, "600000", "浦发银行", {"speed_pct": 1.5}),
            MacQuoteField(1, "600001", "缺少涨速"),
            MacQuoteField(2, "920001", "北交所", {"speed_pct": 6.0}),
        ]
        ranked, quotes = rank_quotes(rows, NOW, rising=True)
        self.assertEqual(quotes["sh600000"].feed.as_of, NOW)
        self.assertEqual([(q.symbol, q.speed_pct) for q in ranked], [("sh600000", 1.5)])
        self.assertIsNone(quotes["sh600000"].turnover_pct)
        self.assertNotIn("points", quotes["sh600000"].model_dump())
        rows[0].fields["turnover"] = 4.388567
        self.assertEqual(
            rank_quotes(rows, NOW, rising=True)[1]["sh600000"].turnover_pct, 4.388567
        )

    def test_index_funding_matches_symbols_even_for_partial_reordered_quotes(self):
        source = EltdxSource()
        with patch.object(MacClient, "get_stock_quotes") as read:
            read.return_value = [
                MacQuoteField(1, "000688", "科创50", {"main_net_amount": 20}),
                MacQuoteField(0, "399001", "深证成指", {"main_buy_net_amount": -10}),
            ]
            result = source._index_funding()
            read.assert_called_once()
            self.assertEqual(
                read.call_args.args[0],
                [(1, "000001"), (0, "399001"), (0, "399006"), (1, "000688")],
            )
            self.assertEqual(
                result.index_funding,
                {
                    "sh000688": IndexFunding(main_net=20),
                    "sz399001": IndexFunding(main_buy_net=-10),
                },
            )

    def test_index_charts_do_not_wait_for_market_history(self):
        source = EltdxSource()
        with (
            patch("ashboard.sources.eltdx.datetime", wraps=datetime) as clock,
            patch.object(source.session.history, "session_dates") as dates,
            patch("ashboard.sources.eltdx.domestic_charts", return_value=[]) as charts,
        ):
            for minute in (15, 25, 30):
                clock.now.return_value = NOW.replace(hour=9, minute=minute)
                source._index_charts()
            dates.assert_not_called()
            self.assertEqual(charts.call_count, 3)
        source.close()

    def test_quote_and_chart_clocks_are_independent(self):
        stale = NOW - timedelta(minutes=5)
        bar = SimpleNamespace(
            time=stale, high=3010, low=2990, close=3000.0, amount=100.0
        )
        first = SimpleNamespace(
            time=NOW.replace(hour=9, minute=31),
            open=2990.0,
            high=3000,
            low=2980,
            close=2995.0,
            amount=10.0,
        )
        minute_bars = SimpleNamespace(read=lambda *_args, **_kwargs: [first, bar])
        row = SimpleNamespace(
            full_code="sh000001", last_price=3100.0, pre_close_price=3000.0
        )
        client = SimpleNamespace(
            quotes=SimpleNamespace(get_snapshots=lambda *_args, **_kwargs: [row]),
            minutes=SimpleNamespace(today=lambda _symbol: None),
        )
        mac = SimpleNamespace(get_tick_chart=lambda *_args, **_kwargs: None)
        source = EltdxSource()
        source.pools.tdx = ClientPool(lambda: cast(TdxClient, client))
        with patch("ashboard.sources.eltdx.datetime", wraps=datetime) as clock:
            clock.now.return_value = NOW
            quotes = source._index_quotes()
        charts = domestic_charts(
            cast(TdxClient, client),
            cast(MacClient, mac),
            NOW,
            cast(MinuteBars, minute_bars),
        )
        engine = MarketService(source, "test").engine
        engine.apply(Observation(charts=charts), NOW)
        assert quotes
        engine.apply(quotes, NOW)
        quote = engine.state.quotes["sh000001"]
        line = engine.series.rows[quote.symbol]
        assert isinstance(line, IndexPriceSeries)
        self.assertEqual(
            line.points[0].model_dump(),
            {"time": "09:30", "price": 2990, "high": 2990, "low": 2990},
        )
        self.assertEqual(line.points[1].amount, 10)
        self.assertNotIn("opening_price", line.points[1].model_dump())
        self.assertEqual(quote.price, 3100)
        self.assertEqual(quote.feed.state, "partial")
        self.assertIsNone(quote.feed.as_of)
        feed = engine.state.charts[quote.symbol].feed
        self.assertEqual(feed.state, "delayed")
        self.assertEqual(feed.as_of, stale)


class DistributionTests(unittest.IsolatedAsyncioTestCase):
    def test_distribution_stops_at_repeated_placeholder_page(self):
        expect_upstream(self, "tdx", "distribution", success=2)
        rows = [
            SimpleNamespace(
                full_code=str(i),
                market_id=i % 2,
                pre_close_price=100,
                last_price=101,
                total_hand=1,
                open_amount=0,
            )
            for i in range(80)
        ]
        with (
            patch.object(TdxClient, "from_hosts"),
            patch("ashboard.sources.queries.DISTRIBUTION_LIMIT", 160),
            patch("ashboard.sources.queries.QuoteApi") as api,
        ):
            api.return_value.list_by_category.side_effect = (
                lambda *args, start, **kwargs: SimpleNamespace(
                    records=rows if start == 0 else [rows[0]] * 80
                )
            )
            result = EltdxSource().queries.read_distribution()
        self.assertEqual(len(result.bins), 23)
        self.assertEqual(sum(b.count for b in result.bins), 80)
        self.assertEqual(result.bins[10].count, 80)

    async def test_distribution_is_on_demand_and_shared_until_expiry(self):
        expect_lookups(self, "breadth_distribution", memory=1, wait=1, load=3)
        self.assertNotIn("distribution", charts.source.collectors())
        with (
            patch.object(
                charts, "_distribution", SingleFlightCache("breadth_distribution", 1)
            ),
            patch("ashboard.cache_utils.monotonic", return_value=121) as clock,
            patch.object(charts, "market") as market,
            patch.object(charts.source.queries, "read_distribution") as read,
        ):
            market.snapshot.phase = "open"
            release = cache_waiter(self, "breadth_distribution")
            read.side_effect = lambda: release.wait(2) and read.return_value
            requests = asyncio.gather(
                charts.breadth_distribution(), charts.breadth_distribution()
            )
            first, second = await requests
            self.assertIs(first, second)
            read.assert_called_once()
            clock.return_value = 180
            self.assertIs(await charts.breadth_distribution(), first)
            clock.return_value = 181
            await charts.breadth_distribution()
            self.assertEqual(read.call_count, 2)
            market.snapshot.phase = "break"
            await charts.breadth_distribution()
            self.assertEqual(read.call_count, 3)


class ChartReplayTests(unittest.IsolatedAsyncioTestCase):
    async def test_auction_index_chart_revises_the_first_upstream_point(self):
        source = EltdxSource()
        market = MarketService(source, "test")
        first_minute = NOW.replace(hour=9, minute=31)
        bars = []
        mainland = SimpleNamespace(
            bars=SimpleNamespace(get=lambda *_a, **_kw: SimpleNamespace(bars=bars)),
            minutes=SimpleNamespace(today=lambda _symbol: None),
        )
        mac = SimpleNamespace(get_tick_chart=lambda *_a, **_kw: None)
        source.pools.tdx = ClientPool(lambda: cast(TdxClient, mainland))
        source.pools.mac = ClientPool(lambda: cast(MacClient, mac))
        await market._publish(Observation(trade_date=NOW.date(), phase="preopen"))
        with patch("ashboard.sources.eltdx.datetime", wraps=datetime) as clock:
            for minute, price, amount in ((15, 3629.098, 0), (25, 3630.064, 100)):
                clock.now.return_value = NOW.replace(hour=9, minute=minute)
                bars[:] = [
                    SimpleNamespace(
                        time=first_minute,
                        open=price,
                        high=price,
                        low=price,
                        close=price,
                        amount=amount,
                    )
                ]
                revision = market.revision
                await market.scheduler._accept("index charts", source._index_charts())
                self.assertGreater(market.revision, revision)
                self.assertEqual(
                    market.series.rows["sh000001"].points,
                    [
                        IndexPricePoint(
                            time="09:30", price=price, high=price, low=price
                        ),
                        IndexPricePoint(
                            time="09:31",
                            price=price,
                            high=price,
                            low=price,
                            amount=amount,
                        ),
                    ],
                )
                self.assertNotIn("turnover", market.series.rows)
        self.assertEqual(market.snapshot.phase, "preopen")

    async def test_placeholder_rolls_session_before_auction_and_revises_the_first_bar(
        self,
    ):
        source = EltdxSource()
        market = MarketService(source, "test")
        monday = (NOW + timedelta(days=3)).replace(hour=9, minute=15)
        friday = SimpleNamespace(time=NOW, amount=100, up_count=1, down_count=2)
        bars = [friday]
        client = Mock()
        client.minutes.today.return_value = {}
        source.pools.tdx = ClientPool(lambda: client)
        chart = IndexRead(
            quote=Quote(
                symbol="sh000001",
                name="上证",
                price=3000,
                previous_close=2980,
                change=20,
                change_pct=0.67,
            ),
            points=[IndexPricePoint(time="10:15", price=3000, high=3000, low=3000)],
            chart_state="ready",
            chart_feed=Feed(as_of=NOW),
        )
        hk = Quote(symbol="HZ5017", name="恒科", price=5000)
        with (
            patch("ashboard.sources.eltdx.datetime", wraps=datetime) as clock,
            patch.object(source.session.minute_bars, "read", return_value=bars),
        ):
            clock.now.return_value = monday.replace(minute=14)
            await market._publish(source._market_history())
            await market._publish(
                Observation(
                    quotes=[hk],
                    charts=[chart],
                    index_funding={"sh000001": IndexFunding(main_net=11)},
                )
            )
            placeholder = SimpleNamespace(
                time=monday.replace(minute=31), amount=0, up_count=0, down_count=0
            )
            bars.append(placeholder)
            await market._publish(source._market_history())
            self.assertEqual(
                source.session.history.session_dates(), (monday.date(), NOW.date())
            )
            self.assertEqual(market.snapshot.trade_date, date(2026, 12, 14))
            self.assertEqual(market.snapshot.phase, "closed")
            self.assertEqual(market.snapshot.previous_trade_date, date(2026, 12, 11))
            self.assertNotIn("turnover", market.series.rows)
            self.assertEqual(market.series.breadth, [])
            self.assertFalse(market.snapshot.index_funding)
            self.assertEqual(market.snapshot.quotes, {hk.symbol: hk})
            self.assertNotIn(chart.quote.symbol, market.snapshot.charts)
            clock.now.return_value = monday
            await market._publish(source._market_history())
            self.assertEqual(market.snapshot.phase, "preopen")
            self.assertIsNone(source.session.history.last_minute)
            self.assertNotIn("turnover", market.series.rows)
            self.assertEqual(market.series.breadth, [])
            bars.remove(placeholder)
            for minute in (25, 30):
                clock.now.return_value = monday.replace(minute=minute)
                await market._publish(source._market_history())
                self.assertEqual(market.snapshot.trade_date, date(2026, 12, 14))
                self.assertNotEqual(market.snapshot.phase, "open")
            await market._publish(Observation(trade_date=date(2026, 12, 11)))
            self.assertEqual(market.snapshot.trade_date, date(2026, 12, 14))
            revision = market.revision
            await market._publish(Observation(charts=[chart]))
            self.assertNotIn(chart.quote.symbol, market.series.rows)
            self.assertEqual(market.revision, revision)
            first = monday.replace(minute=31)
            clock.now.return_value = monday.replace(minute=26)
            bars.append(SimpleNamespace(time=first, amount=5, up_count=2, down_count=1))
            await market._publish(source._market_history())
            self.assertEqual(market.snapshot.phase, "preopen")
            self.assertEqual(
                market.snapshot.charts["turnover"].feed.as_of, clock.now.return_value
            )
            self.assertEqual(
                [
                    p.total
                    for p in cast(TurnoverSeries, market.series.rows["turnover"]).points
                ],
                [5],
            )
            self.assertEqual([p.movers.up for p in market.series.breadth], [2])
            bars[-1] = SimpleNamespace(time=first, amount=7, up_count=3, down_count=4)
            clock.now.return_value = first
            await market._publish(source._market_history())
            self.assertEqual(market.snapshot.phase, "open")
            self.assertEqual(
                [
                    p.total
                    for p in cast(TurnoverSeries, market.series.rows["turnover"]).points
                ],
                [7],
            )
            self.assertEqual([p.movers.up for p in market.series.breadth], [3])
            current = replace(
                chart,
                chart_feed=Feed(as_of=first),
                points=[IndexPricePoint(time="09:31", price=3010, high=3010, low=3010)],
            )
            await market._publish(Observation(charts=[current]))
            self.assertEqual(market.series.rows["sh000001"].points, current.points)

    async def test_index_subscription_spans_open_without_publishing_early(self):
        for opening in (NOW.replace(hour=9, minute=30), NOW.replace(hour=13, minute=0)):
            source = EltdxSource()
            stop = asyncio.Event()
            service = MarketService(source, "test")
            with (
                patch("ashboard.scheduler.datetime", wraps=datetime) as clock,
                patch("ashboard.sources.live_quotes.datetime", clock),
                self.assertLogs("uvicorn.error", "INFO") as logs,
            ):
                clock.now.return_value = opening - timedelta(seconds=31)

                def snapshot():
                    self.assertEqual(
                        clock.now.return_value, opening - timedelta(seconds=31)
                    )

                async def advance(stop, timeout):
                    if timeout <= 0:
                        return
                    self.assertAlmostEqual(timeout, 1, delta=0.1)
                    clock.now.return_value = opening - timedelta(seconds=30)

                async def batches(symbols, deadline, *, stop):
                    self.assertAlmostEqual(
                        deadline - asyncio.get_running_loop().time(), 7230, delta=1
                    )
                    for offset, price in [
                        (-25, 3100),
                        (-1, 3101),
                        (1, 3102),
                        (2, 3103),
                    ]:
                        clock.now.return_value = opening + timedelta(seconds=offset)
                        yield [
                            SimpleNamespace(
                                full_code="sh000001",
                                last_price=price,
                                last_close_price=3000,
                            )
                        ]
                        if offset < 0:
                            self.assertEqual(service.revision, 0)
                    stop.set()

                with (
                    patch("ashboard.sources.live_quotes.live_quotes", batches),
                    patch.object(source, "_index_quotes", snapshot),
                    patch("ashboard.scheduler._wait_for_stop", advance),
                ):
                    await service.scheduler._collect(
                        stop,
                        "index quotes",
                        source.collectors()["index quotes"],
                    )
            self.assertEqual(service.revision, 2)
            self.assertEqual(service.snapshot.quotes["sh000001"].price, 3103)
            self.assertEqual(sum("首次变价" in line for line in logs.output), 1)
            self.assertIn("距开盘 1.000 秒", logs.output[-1])

    async def test_preconnected_clients_survive_until_first_poll(self):
        source = EltdxSource()
        service = MarketService(source, "test", preconnect=source.preconnect)
        opening = NOW.replace(hour=13, minute=0)
        for name, use_tdx, use_mac in (
            ("index charts", True, True),
            ("market history", True, False),
            ("breadth counts", True, False),
            ("index funding", False, True),
        ):
            stop = asyncio.Event()
            with (
                patch("ashboard.scheduler.datetime", wraps=datetime) as clock,
                patch.object(source.pools.mac, "_factory") as mac,
                patch("eltdx.TdxClient.from_hosts") as factory,
            ):
                clock.now.return_value = opening - timedelta(seconds=30)

                async def wait_for_open(stop, timeout):
                    if timeout <= 0:
                        return
                    self.assertEqual(timeout, 30)
                    self.assertEqual(service.revision, 0)
                    self.assertEqual(
                        factory.return_value.connect.call_count, int(use_tdx)
                    )
                    self.assertEqual(
                        mac.return_value.ensure_connected.call_count, int(use_mac)
                    )
                    factory.return_value.close.assert_not_called()
                    mac.return_value.close.assert_not_called()
                    clock.now.return_value = opening

                def read():
                    self.assertEqual(clock.now.return_value, opening)
                    stop.set()

                with patch("ashboard.scheduler._wait_for_stop", wait_for_open):
                    await service.scheduler._collect(stop, name, Collector(5, read))
                self.assertEqual(factory.return_value.close.call_count, int(use_tdx))
                self.assertEqual(mac.return_value.close.call_count, int(use_mac))

    async def test_failure_preserves_chart_for_a_lagging_subscriber(self):
        source = EltdxSource()
        service = MarketService(source, "test")

        chart = IndexRead(
            quote=Quote(symbol="sh000001", name="上证"),
            points=[IndexPricePoint(time="10:15", price=3000, high=3000, low=3000)],
            chart_state="ready",
            chart_feed=Feed(state="live", as_of=NOW),
        )
        failed = IndexRead(
            quote=Quote(symbol=chart.quote.symbol, name=chart.quote.name),
            chart_state="failed",
        )
        await service._publish(Observation(charts=[chart]))
        await service._publish(Observation(charts=[failed]))
        revision, replay = await asyncio.wait_for(service.after(0), 1)
        self.assertEqual(revision, 1)
        meta = replay.get("charts", {})["sh000001"]
        assert meta is not None
        self.assertEqual((meta.state, meta.feed.as_of), ("ready", NOW))
        self.assertEqual(
            [
                (p.time, p.price)
                for p in cast(
                    IndexPriceSeries, service.series.rows[chart.quote.symbol]
                ).points
            ],
            [("10:15", 3000)],
        )
