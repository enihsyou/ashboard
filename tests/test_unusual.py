import unittest
from dataclasses import replace
from datetime import date, datetime, time, timedelta
from struct import pack
from types import SimpleNamespace
from unittest.mock import Mock, patch

from eltdx import MacClient
from eltdx.mac.models import UnusualItem
from pydantic import ValidationError

from ashboard import metrics
from ashboard.calendar import SHANGHAI
from ashboard.models import Anomalies, Anomaly, Feed
from ashboard.sources.anomaly_quotes import anomaly_stock_names, security_quotes
from ashboard.sources.unusual import (
    EventWindow,
    LimitWaves,
    MarketUnusualCmd,
    read_stock_history,
    to_event,
)


class UnusualTests(unittest.TestCase):
    def test_event_time_preserves_microseconds_and_requires_seconds(self):
        event = to_event(
            UnusualItem(
                1, 1, "600001", "测试", time(9, 30, 15, 123456), "拉升", "", 0x1D
            ),
            date(2026, 12, 11),
        )
        assert event is not None
        self.assertEqual(event.time, "09:30:15.123456")
        for invalid in ("09:30", "9:30:15", "24:00:00", "09:30:60", "09:30:15+08:00"):
            with self.subTest(invalid=invalid), self.assertRaises(ValidationError):
                Anomaly.model_validate({**event.model_dump(), "time": invalid})

    def test_zero_snapshot_is_missing_during_auction_only(self):
        client = Mock()
        row = SimpleNamespace(
            full_code="sh600001", last_price=0.0, pre_close_price=10, amount=0
        )
        client.quotes.get_snapshots.return_value = [row]
        names = {row.full_code: "测试"}
        stamp = datetime(2026, 12, 11, 9, 25, 0, 119000, tzinfo=SHANGHAI)
        feed = Feed(as_of=stamp)
        with self.assertNoLogs("ashboard", "WARNING"):
            quote = security_quotes(client, names, feed)[row.full_code]
        self.assertIsNone(quote.price)
        self.assertEqual(quote.previous_close, 10)
        with self.assertLogs("ashboard.instruments", "WARNING"):
            security_quotes(client, names, Feed(as_of=stamp.replace(minute=30)))
        row.last_price = -1
        with self.assertLogs("ashboard.instruments", "WARNING"):
            security_quotes(client, names, feed)

    def test_stock_anomaly_quotes_include_amount_without_turnover(self):
        event = to_event(
            UnusualItem(1, 1, "600001", "测试", time(9, 30), "拉升", "", 0x1D),
            date(2026, 12, 11),
        )
        assert event is not None
        page = Anomalies(items=[event])
        client = Mock()
        client.quotes.get_snapshots.return_value = [
            SimpleNamespace(
                full_code=event.symbol,
                last_price=11,
                pre_close_price=10,
                amount=2e8,
                total_hand=200_000,
            )
        ]
        page.items.append(event)
        quotes = security_quotes(client, anomaly_stock_names(page), Feed())
        self.assertEqual(list(quotes), [event.symbol])
        self.assertEqual(quotes[event.symbol].amount, 2e8)
        self.assertIsNone(quotes[event.symbol].turnover_pct)

    def test_decodes_multiple_event_types_in_one_response(self):
        cases = [
            (0x10, 10, pack("<Bfff", 0, 0, 42, 12.5), "大单托盘", "12.50/42.00", "up"),
            (0x15, 9, pack("<Bfff", 0, 0, 61, 0), "竞价异动", "0.00%/61.00", "neutral"),
            (0x15, 9, pack("<Bfff", 1, 0, 62, 0), "竞价对倒", "0.00%/62.00", "neutral"),
            (0x15, 9, pack("<Bfff", 2, 0.125, 63, 0), "竞价拉升", "12.50%/63.00", "up"),
            (
                0x15,
                15,
                pack("<Bfff", 3, -0.125, 64, 0),
                "尾盘打压",
                "-12.50%/64.00",
                "down",
            ),
            (0x16, 10, pack("<Bfff", 255, -0.0625, 0, 0), "盘中弱势", "-6.25%", "down"),
            (0x16, 10, pack("<Bfff", 0, 0.0625, 0, 0), "盘中强势", "6.25%", "up"),
            (0x1D, 10, pack("<Bfff", 0, 0.03125, 0, 0), "急速拉升", "3.12%", "up"),
            (0x1E, 10, pack("<Bfff", 1, -0.03125, 0, 0), "急速下跌", "-3.12%", "down"),
            (0x14, 10, pack("<BBff3x", 0, 4, 10, 2), "封涨大减", "10.00/2.00", "down"),
            (0x14, 10, pack("<BBff3x", 1, 4, 10, 2), "封跌大减", "10.00/2.00", "up"),
            (0x14, 10, pack("<BBff3x", 0, 5, 10, 2), "打开涨停", "10.00/2.00", "down"),
            (0x14, 10, pack("<BBff3x", 1, 5, 10, 2), "打开跌停", "10.00/2.00", "up"),
            (0x03, 10, pack("<Bfff", 1, 2, 3, 0), "主力卖出", "2.00/3.00", "down"),
            (0xFF, 10, bytes(13), "异动类型0xff", None, "neutral"),
        ]
        records = b"".join(
            pack("<H6sxBxH2x13sxBH", 1, b"600000", kind, index, payload, hour, 2502)
            for index, (kind, hour, payload, *_) in enumerate(cases)
        )
        names = b",".join(["浦发银行".encode("gbk")] * len(cases))
        rows = MarketUnusualCmd(1).parse_response(
            pack("<H", len(cases)) + records + names
        )
        for row, (_, _, _, label, value, direction) in zip(rows, cases, strict=True):
            with self.subTest(kind=hex(row.unusual_type), label=label):
                event = to_event(row, date(2026, 12, 11))
                assert event is not None
                self.assertEqual(event.name, "浦发银行")
                self.assertEqual(
                    (event.label, event.value, event.direction),
                    (label, value, direction),
                )

    def test_stock_cursor_skips_boards_and_overlapping_poll_row(self):
        now = datetime(2026, 12, 11, 10, tzinfo=SHANGHAI)
        rows = [
            UnusualItem(i, 1, code, code, time(9, 30, i), "拉升", "", 0x1D)
            for i, code in enumerate(["600001", "880001", "600002", "600003"])
        ]

        def read(_client, market, start, count):
            self.assertNotEqual(market, 2)
            return rows[start : start + count] if market == 1 else []

        window = EventWindow()
        client = MacClient(host="primary")
        with patch("ashboard.sources.unusual.read_rows", side_effect=read):
            page = read_stock_history(client, now.date(), (0, 3))
            self.assertEqual(
                [item.symbol for item in page.items], ["sh600002", "sh600001"]
            )
            self.assertIsNone(page.history_cursor)
            window.read(client, now.date(), now, closed=False)
            rows.append(
                UnusualItem(4, 1, "600004", "新股", time(9, 31), "拉升", "", 0x1D)
            )
            page, _, _ = window.read(client, now.date(), now, closed=False)
        self.assertEqual(
            [item.symbol for item in page.items],
            ["sh600004", "sh600003", "sh600002", "sh600001"],
        )
        self.assertEqual(page.feed.state, "live")
        self.assertEqual(page.feed.as_of, now.replace(hour=9, minute=31))

    def test_only_lost_overlap_counts_as_cursor_reset(self):
        now = datetime(2026, 12, 11, 10, tzinfo=SHANGHAI)
        rows = [UnusualItem(0, 1, "600001", "测试", time(9, 30), "拉升", "", 0x1D)]

        def read(_client, market, start, count):
            return rows[start : start + count] if market == 1 else []

        def count(name, **labels):
            return (
                metrics.registry.get_sample_value(
                    "ashboard_anomaly_" + name, {"market": "1", **labels}
                )
                or 0
            )

        self.enterContext(patch.object(metrics, "enabled", True))
        self.enterContext(patch("ashboard.sources.unusual.read_rows", side_effect=read))
        window, client = EventWindow(), MacClient(host="primary")
        resets = count("cursor_resets_total", reason="empty")
        appended = count("appended_rows_total")
        polls = count("reads_total", purpose="poll")
        window.read(client, now.date(), now, closed=False)
        window.read(client, now.date(), now, closed=False)
        self.assertEqual(count("cursor_resets_total", reason="empty"), resets)
        self.assertEqual(count("cursor"), 1)
        self.assertEqual(count("appended_rows_total"), appended)
        rows.append(replace(rows[0], index=1, code="600002"))
        window.read(client, now.date(), now, closed=False)
        self.assertEqual(count("appended_rows_total"), appended + 1)
        for reason, code in [("revised", "600002"), ("different", "600003")]:
            before = count("cursor_resets_total", reason=reason)
            rows[-1] = replace(rows[-1], code=code, value="2.13%")
            window.read(client, now.date(), now, closed=False)
            self.assertEqual(count("cursor_resets_total", reason=reason), before + 1)
            self.assertEqual(count("appended_rows_total"), appended + 1)
        rows.clear()
        window.read(client, now.date(), now, closed=False)
        self.assertEqual(count("cursor_resets_total", reason="empty"), resets + 1)
        self.assertEqual(count("cursor"), 0)
        self.assertEqual(count("reads_total", purpose="poll"), polls + 5)

    def test_initial_window_reuses_last_block_and_only_fetches_older_rows(self):
        now = datetime(2026, 12, 11, 10, tzinfo=SHANGHAI)
        rows = [
            UnusualItem(i, 1, "600001", "测试", time(9, 30), "拉升", "", 0x1D)
            for i in range(628)
        ]
        requests = []

        def read(_client, market, start, count):
            if market != 1:
                return []
            if count > 1:
                requests.append((start, count))
            return rows[start : start + count]

        with patch("ashboard.sources.unusual.read_rows", side_effect=read):
            for size in (628, 604):
                with self.subTest(size=size):
                    rows = rows[:size]
                    requests.clear()
                    page, _, _ = EventWindow().read(
                        MacClient(host="primary"),
                        now.date(),
                        now,
                        closed=False,
                    )
                    self.assertEqual(len(page.items), 24)
                    self.assertEqual(page.history_cursor, f"0,{size - 24}")
                    self.assertEqual(
                        requests,
                        [(600, 600)] if size == 628 else [(600, 600), (552, 48)],
                    )

    def test_open_limit_waves_use_rolling_distinct_symbols_per_direction(self):
        detector = LimitWaves()
        first = datetime(2026, 12, 11, 10, 0, 30, tzinfo=SHANGHAI)

        def emit(seconds, codes, label="打开涨停", delay=0):
            stamp = first + timedelta(seconds=seconds)
            events = [
                Anomaly(
                    id=str(i),
                    symbol=f"sh{600000 + i}",
                    name="测试",
                    kind="stock",
                    time=stamp.time().isoformat(),
                    label=label,
                    direction="down",
                )
                for i in codes
            ]
            return detector.detect(
                events, first.date(), stamp + timedelta(seconds=delay)
            )

        self.assertEqual(emit(0, range(9)), [])
        self.assertEqual(emit(3, [1, 2, 2]), [])
        self.assertEqual(emit(4, range(10), "封涨停板"), [])
        self.assertEqual(emit(5, range(9), "打开跌停"), [])
        self.assertEqual(emit(59, [9])[0].label, "炸板潮")
        self.assertEqual(emit(59, [10, 11]), [])
        self.assertEqual(emit(60, [9], "打开跌停")[0].label, "翘板潮")
        self.assertEqual(emit(60, range(12, 16)), [])
        self.assertEqual(emit(61, [16])[0].count, 10)
        self.assertEqual(emit(180, range(10), delay=60), [])
        self.assertEqual(emit(300, range(9)), [])
        self.assertEqual(emit(360, [9]), [])

    def test_limit_waves_span_both_exchanges_and_include_overflow(self):
        now = datetime(2026, 12, 11, 10, tzinfo=SHANGHAI)
        rows = {0: [], 1: []}

        def read(_client, market, start, count):
            return rows[market][start : start + count]

        def append(market, number, label):
            for i in range(number):
                code = f"{600000 + i:06d}" if market else f"{1 + i:06d}"
                rows[market].append(
                    UnusualItem(
                        len(rows[market]),
                        market,
                        code,
                        "测试",
                        time(10),
                        label,
                        "",
                        0x14,
                    )
                )

        window = EventWindow()
        client = MacClient(host="primary")
        with patch("ashboard.sources.unusual.read_rows", side_effect=read):
            append(1, 12, "打开跌停")
            self.assertEqual(window.read(client, now.date(), now, closed=False)[2], [])
            append(0, 5, "打开涨停")
            append(1, 5, "打开涨停")
            append(1, 25, "拉升")
            _, _, waves = window.read(client, now.date(), now, closed=False)
            self.assertEqual([(w.label, w.count) for w in waves], [("炸板潮", 10)])
            self.assertEqual(window.read(client, now.date(), now, closed=False)[2], [])

    def test_burst_keeps_new_alerts_outside_the_display_page(self):
        now = datetime(2026, 12, 11, 10, tzinfo=SHANGHAI)
        rows = [
            UnusualItem(i, 1, "600001", "测试", time(9, 30, i), "拉升", "", 0x1D)
            for i in range(55)
        ]
        end = 25

        def read(_client, market, start, count):
            return rows[start : min(end, start + count)] if market == 1 else []

        window = EventWindow()
        client = MacClient(host="primary")
        with patch("ashboard.sources.unusual.read_rows", side_effect=read):
            _, baseline, _ = window.read(client, now.date(), now, closed=False)
            self.assertFalse(baseline)
            end = 55
            burst, alerts, _ = window.read(client, now.date(), now, closed=False)
            self.assertEqual(len(burst.items), 24)
            self.assertEqual(burst.history_cursor, "0,31")
            self.assertEqual(
                [item.time for item in alerts],
                [row.time.isoformat() for row in reversed(rows[25:31])],
            )
            self.assertFalse(window.read(client, now.date(), now, closed=False)[1])

    def test_event_id_is_stable_across_server_index_and_value_drift(self):
        session = date(2026, 12, 24)
        first = to_event(
            UnusualItem(
                5474, 1, "601360", "三六零", time(11, 14, 22), "撑杆跳高", "2.05%", 0x08
            ),
            session,
        )
        shifted = to_event(
            UnusualItem(
                5471, 1, "601360", "三六零", time(11, 14, 22), "撑杆跳高", "2.13%", 0x08
            ),
            session,
        )
        same_second = to_event(
            UnusualItem(
                5472, 1, "601360", "三六零", time(11, 14, 22), "急速拉升", "1.52%", 0x1D
            ),
            session,
        )
        assert first is not None and shifted is not None and same_second is not None
        self.assertEqual(first.id, "2026-12-24:sh601360:11:14:22:撑杆跳高")
        self.assertEqual(first.id, shifted.id)
        self.assertNotEqual(first.id, same_second.id)

        now = datetime(2026, 12, 24, 11, 14, 47, tzinfo=SHANGHAI)
        primary = [
            UnusualItem(
                10, 1, "601360", "三六零", time(11, 14, 10), "加速拉升", "1.52%", 0x04
            ),
            UnusualItem(
                11, 1, "601360", "三六零", time(11, 14, 22), "撑杆跳高", "2.10%", 0x08
            ),
        ]
        mirror = [
            UnusualItem(
                7, 1, "601360", "三六零", time(11, 14, 10), "加速拉升", "1.52%", 0x04
            ),
            UnusualItem(
                8, 1, "601360", "三六零", time(11, 14, 22), "撑杆跳高", "2.10%", 0x08
            ),
        ]
        current = primary

        def read(_client, market, start, count):
            return current[start : start + count] if market == 1 else []

        self.enterContext(patch.object(metrics, "enabled", True))

        def checks(node, result):
            return (
                metrics.registry.get_sample_value(
                    "ashboard_anomaly_overlap_checks_total",
                    {"market": "1", "node": node, "result": result},
                )
                or 0
            )

        changes = checks("changed", "mismatch")
        stable = checks("same", "match")
        window = EventWindow()
        with patch("ashboard.sources.unusual.read_rows", side_effect=read):
            before, _, _ = window.read(
                MacClient(host="primary"), session, now, closed=False
            )
            current = mirror
            after, alerts, _ = window.read(
                MacClient(host="mirror"), session, now, closed=False
            )
            window.read(MacClient(host="mirror"), session, now, closed=False)
        self.assertEqual(checks("changed", "mismatch"), changes + 1)
        self.assertEqual(checks("same", "match"), stable + 1)
        self.assertEqual(
            [item.id for item in after.items], [item.id for item in before.items]
        )
        self.assertEqual(alerts, [])

    def test_unknown_unusual_protocols_log_payload_once(self):
        cases = [
            (0x14, 10, pack("<BBff3x", 0, 3, 10, 2), "涨跌停(涨)"),
            (0x15, 9, pack("<Bfff", 0, 0, 61, 0), "竞价异动"),
            (0xFF, 10, bytes(range(1, 14)), "异动类型0xff"),
        ]
        records = b"".join(
            pack("<H6sxBxH2x13sxBH", 1, b"600000", kind, index, payload, hour, 2502)
            for index, (kind, hour, payload, _) in enumerate(cases)
        )
        names = b",".join(["浦发银行".encode("gbk")] * len(cases))
        body = pack("<H", len(cases)) + records + names

        with patch("ashboard.sources.unusual._logged_unknown", set()):
            with self.assertLogs("ashboard.sources.unusual", level="WARNING") as logs:
                rows = MarketUnusualCmd(1).parse_response(body)
                MarketUnusualCmd(1).parse_response(body)
        self.assertEqual([row.desc for row in rows], [label for *_, label in cases])
        self.assertEqual(len(logs.output), len(cases))
        for message, (kind, _, payload, label) in zip(logs.output, cases, strict=True):
            self.assertIn("600000", message)
            self.assertIn("浦发银行", message)
            self.assertIn(f"type={kind:#04x}", message)
            self.assertIn(f"label={label}", message)
            self.assertIn(f"payload={payload.hex()}", message)
