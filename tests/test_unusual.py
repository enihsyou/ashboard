import unittest
from datetime import date
from struct import pack

from ashboard.sources.unusual import MarketUnusualCmd, to_event


class UnusualTests(unittest.TestCase):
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
