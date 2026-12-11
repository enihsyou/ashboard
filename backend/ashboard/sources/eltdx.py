from __future__ import annotations

from datetime import date, datetime
from time import monotonic
from zoneinfo import ZoneInfo

from eltdx import ExTdxClient, MacClient, TdxClient
from eltdx.mac.bitmap import FieldBit
from eltdx.mac.enums import Category, SortOrder, SortType
from eltdx.models.money_flow import MoneyFlowBlock

from ashboard.models import (
    Anomalies,
    Breadth,
    BreadthBin,
    Feed,
    FlowValues,
    Funding,
    MarketSnapshot,
    Turnover,
)
from ashboard.sources.anomaly_quotes import with_anomaly_quotes
from ashboard.sources.quotes import (
    ASIA,
    GLOBAL,
    NQ_FUTURE,
    domestic_indexes,
    external_quote,
    free_float_shares,
    hang_seng_tech,
    ranking,
    request,
    unavailable_quote,
)
from ashboard.sources.totals import (
    MARKET_SCOPE,
    breadth_points,
    latest_session,
    percent_bins,
    trading_phase,
    turnover_points,
)
from ashboard.sources.unusual import EventWindow

SHANGHAI = ZoneInfo("Asia/Shanghai")
MARKET_INDEX = "sh880001"


class EltdxSource:
    def __init__(self) -> None:
        self.client: TdxClient | None = None
        self.mac: MacClient | None = None
        self.external: ExTdxClient | None = None
        self.events = EventWindow()
        self._distribution_session: date | None = None
        self._distribution_expiry = 0.0
        self._distribution: list[BreadthBin] = []
        self._distribution_feed = Feed()
        self._share_session: date | None = None
        self._share_expiry = 0.0
        self._shares: dict[str, float] = {}
        self._anomalies: Anomalies | None = None
        self._anomaly_expiry = 0.0

    def close(self) -> None:
        for client in (self.client, self.mac, self.external):
            if client is not None:
                request("close", client.close)

    def read(self) -> MarketSnapshot:
        if self.client is None:
            self.client = TdxClient.from_hosts(timeout=3, probe_hosts=False)
        if self.mac is None:
            self.mac = MacClient(timeout=3)
        if self.external is None:
            self.external = ExTdxClient(timeout=3)
        client, mac, external = self.client, self.mac, self.external

        now = datetime.now(SHANGHAI)
        summary = request("market statistics", client.helpers.market_stat)
        series = request(
            "market minute bars",
            lambda: client.bars.get(
                MARKET_INDEX, period="1min", kind="index", count=500
            ),
        )
        today, previous = latest_session(series.bars if series is not None else ())
        last_minute = today[-1].time.astimezone(SHANGHAI) if today else None
        trade_date = last_minute.date() if last_minute is not None else None
        prior_date = previous[-1].time.date() if previous else None
        phase = trading_phase(now, last_minute)
        closed = phase in {"closed", "preopen"} or (
            trade_date is not None and trade_date != now.date()
        )
        as_of = last_minute if closed else now if trade_date is not None else None
        market_feed = Feed(
            status="closed" if closed else "live", scope=MARKET_SCOPE, as_of=as_of
        )
        chart_feed = (
            market_feed.model_copy(update={"as_of": last_minute}) if today else Feed()
        )
        breadth = breadth_points(today)
        bins, distribution_feed = self._read_distribution(mac, trade_date, market_feed)
        shares = self._read_free_float(client, trade_date, prior_date)
        anomalies = self._read_anomalies(
            client, mac, trade_date, now, market_feed, closed=closed
        )

        return MarketSnapshot(
            source="eltdx",
            generated_at=datetime.now(SHANGHAI),
            trade_date=trade_date.isoformat() if trade_date is not None else None,
            phase=phase,
            indexes=[
                *domestic_indexes(client, market_feed, mac),
                hang_seng_tech(external),
            ],
            apac=[unavailable_quote(instrument) for instrument in ASIA],
            globals=[
                *(external_quote(external, instrument) for instrument in GLOBAL),
                unavailable_quote(NQ_FUTURE),
            ],
            breadth=Breadth(
                feed=market_feed if summary is not None or breadth else Feed(),
                distribution_feed=distribution_feed,
                up=summary.up_count
                if summary is not None
                else breadth[-1].up
                if breadth
                else None,
                down=summary.down_count
                if summary is not None
                else breadth[-1].down
                if breadth
                else None,
                flat=summary.neutral_count if summary is not None else None,
                points=breadth,
                bins=bins,
            ),
            turnover=Turnover(feed=chart_feed, points=turnover_points(today, previous)),
            funding=read_funding(client, trade_date, market_feed),
            rankings=ranking(mac, client, shares, market_feed),
            anomalies=anomalies,
        )

    def _read_distribution(
        self, mac: MacClient, trade_date: date | None, market_feed: Feed
    ) -> tuple[list[BreadthBin], Feed]:
        now = monotonic()
        if trade_date != self._distribution_session or now >= self._distribution_expiry:
            quotes = request(
                "A-share distribution",
                lambda: mac.get_stock_quotes_list(
                    Category.A,
                    count=6_400,
                    sort_type=SortType.CODE,
                    sort_order=SortOrder.ASC,
                    fields=[FieldBit.PRE_CLOSE, FieldBit.CLOSE, FieldBit.VOL],
                ),
            )
            self._distribution_session = trade_date
            self._distribution_expiry = now + (
                240 if market_feed.status == "closed" else 15
            )
            self._distribution = percent_bins(quotes) if quotes else []
            if quotes:
                complete = {row.market for row in quotes} == {0, 1, 2} and len(
                    quotes
                ) < 6_400
                self._distribution_feed = Feed(
                    status=market_feed.status if complete else "partial",
                    scope=MARKET_SCOPE if complete else None,
                    as_of=market_feed.as_of,
                )
            else:
                self._distribution_feed = Feed()
        return self._distribution, self._distribution_feed

    def _read_free_float(
        self, client: TdxClient, session: date | None, previous: date | None
    ) -> dict[str, float]:
        if session is None:
            return {}
        now = monotonic()
        if session != self._share_session or now >= self._share_expiry:
            self._shares = (
                request(
                    "free-float shares",
                    lambda: free_float_shares(client, session, previous),
                )
                or {}
            )
            self._share_expiry = now + (3_600 if self._shares else 300)
            self._share_session = session
        return self._shares

    def _read_anomalies(
        self,
        client: TdxClient,
        mac: MacClient,
        session: date | None,
        now: datetime,
        feed: Feed,
        *,
        closed: bool,
    ) -> Anomalies:
        if session is None:
            return Anomalies()
        checked_at = monotonic()
        if (
            session != self.events.session
            or checked_at >= self._anomaly_expiry
            or self._anomalies is None
        ):
            events = self.events.read(mac, session, now, closed=closed)
            self._anomalies = with_anomaly_quotes(client, events, feed)
            self._anomaly_expiry = checked_at + (120 if closed else 5)
        return self._anomalies


def read_funding(client: TdxClient, session: date | None, market_feed: Feed) -> Funding:
    if session is None:
        return Funding()
    flow = request("market money flow", lambda: client.money_flow.daily(MARKET_INDEX))
    if (
        not isinstance(flow, MoneyFlowBlock)
        or not flow.records
        or flow.records[0].date != session
    ):
        return Funding()
    record = flow.records[0]
    return Funding(
        feed=Feed(status="partial", scope="通达信大盘", as_of=market_feed.as_of),
        current=FlowValues(
            super_large=record.main_super_large_net,
            large=record.main_large_net,
            medium=record.main_medium_net,
            small=record.main_small_net,
            main_net=record.main_net,
            main_buy_net=record.main_buy_net,
        ),
    )
