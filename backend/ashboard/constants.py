"""Shared backend constants. Numeric durations are in seconds unless noted."""

REVISION_BARS = 2  # Refresh the forming minute and the previous close.

HTTP_TIMEOUT = 10

REVIEW_DAYS = 50  # Closed sessions available for snapshot reconstruction.
DAILY_COUNT = 120 + 23  # The first displayed session needs 23 earlier closes for BBI.
