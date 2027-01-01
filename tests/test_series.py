import unittest

from ashboard.models import IndexPricePoint
from ashboard.series import coalesce_series, prefer_present


class SeriesTests(unittest.TestCase):
    def test_revisions_have_explicit_null_policy_and_keep_prior_snapshot(self):
        prior = IndexPricePoint(
            time="09:31", price=100, high=100, low=100, momentum=2, leading_value=90
        )
        changed = IndexPricePoint(
            time="09:31", price=101, high=101, low=101, momentum=0
        )
        tail = IndexPricePoint(time="09:32", price=102, high=102, low=102)
        merged = coalesce_series(
            [prior, tail], [changed], key=lambda p: p.time, merge=prefer_present
        )
        self.assertEqual(
            merged,
            [
                IndexPricePoint(
                    time="09:31",
                    price=101,
                    high=101,
                    low=101,
                    momentum=0,
                    leading_value=90,
                ),
                tail,
            ],
        )
        self.assertEqual(
            coalesce_series([prior], [changed], key=lambda p: p.time), [changed]
        )
        self.assertIsNone(changed.leading_value)
        self.assertEqual(prior.momentum, 2)
