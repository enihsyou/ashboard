"""Shared backend constants. Numeric durations are in seconds unless noted."""

from datetime import timedelta

MINUTE = timedelta(minutes=1)
PREWARM = timedelta(seconds=30)
QUOTE_DELAY = timedelta(minutes=2)
SETTLEMENT_DELAY = MINUTE
REVISION_BARS = 2  # Refresh the forming minute and the previous close.
CLOCK_INTERVAL = 60

HTTP_TIMEOUT = 10
TDX_POOL_SIZE = 6
MAC_POOL_LIMIT = 4

REVIEW_DAYS = 50  # 25 visible sessions plus one screen for panning.
REVIEW_LOOKBACK = REVIEW_DAYS + 2  # Include the previous close and a partial day.
DAILY_COUNT = 120 + 23  # The first displayed session needs 23 earlier closes for BBI.
ETF_RETRY = timedelta(seconds=5)
ANALYSIS_DAYS = 20
