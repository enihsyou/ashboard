from datetime import datetime, timedelta
from math import sin
from zoneinfo import ZoneInfo

from ashboard.models import (
    Anomalies,
    Anomaly,
    AnomalyCharts,
    Breadth,
    BreadthBin,
    BreadthPoint,
    Feed,
    FlowPoint,
    Funding,
    MarketSnapshot,
    PricePoint,
    Quote,
    Rankings,
    Turnover,
    TurnoverPoint,
)

BEIJING = ZoneInfo("Asia/Shanghai")


def demo_snapshot() -> MarketSnapshot:
    date = datetime(2026, 12, 10, 13, 34, tzinfo=BEIJING)
    day = date.replace(hour=0, minute=0)
    slots = [*range(571, 691), *range(781, 901)]
    session_minutes = [
        (day + timedelta(minutes=slot)).strftime("%H:%M") for slot in slots
    ]
    minutes = session_minutes[:154]
    hk_minutes = [
        (day + timedelta(minutes=slot)).strftime("%H:%M")
        for slot in (*range(571, 721), *range(781, 815))
    ]
    feed = Feed(status="live", scope="沪深京", as_of=date)

    def quote(
        symbol: str,
        name: str,
        price: float,
        pct: float,
        market: str,
        speed: float | None = None,
        show_volume: bool = False,
    ) -> Quote:
        previous = price / (1 + pct / 100)
        chart_minutes = hk_minutes if market == "香港" else minutes
        points = [
            PricePoint(
                time=time,
                price=round(
                    previous
                    + (price - previous) * (index + 1) / len(chart_minutes)
                    + previous * sin(index / 8 + len(name)) / 530,
                    3,
                ),
                volume=round((22 + 90 / (index + 4) + 9 * sin(index / 3)) * 10_000)
                if show_volume
                else None,
                leading_value=round(
                    previous
                    + (price - previous) * (index + 1) / len(chart_minutes) * 1.25
                    + previous * sin(index / 10 + 1) / 470,
                    3,
                )
                if symbol == "sh000001"
                else None,
                momentum=round(0.23 * sin(index / 7) + 0.07 * sin(index), 4)
                if symbol == "sh000001"
                else None,
            )
            for index, time in enumerate(chart_minutes)
        ]
        points[-1].price = price
        return Quote(
            symbol=symbol,
            name=name,
            price=price,
            previous_close=previous,
            change=price - previous,
            change_pct=pct,
            speed_pct=speed,
            amount=price * 31000000 if speed is not None else None,
            actual_turnover_pct=abs(pct) * 0.67 if speed is not None else None,
            market=market,
            currency="CNY" if market in {"上海", "深圳", "北京"} else None,
            feed=Feed(status="live", as_of=date),
            points=points,
        )

    indexes = [
        quote("sh000001", "上证指数", 3421.80, 0.68, "上海", show_volume=True),
        quote("sz399001", "深证成指", 12657.86, 0.91, "深圳", show_volume=True),
        quote("sz399006", "创业板指", 3152.09, 1.18, "深圳", show_volume=True),
        quote("sh000688", "科创50", 1339.74, 0.92, "上海", show_volume=True),
        quote("HZ5017", "恒生科技", 5311.15, -0.36, "香港", show_volume=True),
    ]
    apac = [
        Quote(symbol="N225", name="日经225", market="东京", currency="JPY"),
        Quote(symbol="TWII", name="台湾加权", market="台北", currency="TWD"),
        Quote(symbol="KS11", name="韩国 KOSPI", market="首尔", currency="KRW"),
    ]
    globals_ = [
        quote("xauusd", "现货黄金", 4296.38, 0.25, "全球"),
        quote("wti", "WTI 原油", 60.36, -0.31, "NYMEX"),
        Quote(symbol="NQ00Y", name="小型纳指当月连续", market="CME", currency="USD"),
    ]
    stock_catalog = [
        ("sh688120", "华海清科", 112.83, 7.43, "上海"),
        ("sz300059", "东方财富", 27.16, 4.81, "深圳"),
        ("sh603019", "中科曙光", 88.29, 5.23, "上海"),
        ("sz000066", "中国长城", 17.82, 6.31, "深圳"),
        ("sz000948", "南天信息", 22.14, 4.33, "深圳"),
        ("sh600938", "中国海油", 26.72, -3.64, "上海"),
        ("sh603799", "华友钴业", 56.24, -3.74, "上海"),
        ("sz300433", "蓝思科技", 23.26, -2.42, "深圳"),
        ("sh600309", "万华化学", 63.77, -2.39, "上海"),
        ("sh600036", "招商银行", 42.87, -1.75, "上海"),
    ]
    stocks = [
        quote(*item, speed=(2.5 - index * 0.26) if index < 5 else (index - 15) * 0.19)
        for index, item in enumerate(stock_catalog)
    ]

    breadth_points = [
        BreadthPoint(
            time=time,
            up=round(3590 + 3.4 * index + 148 * sin(index / 16)),
            down=round(1470 - 3.6 * index - 82 * sin(index / 17)),
        )
        for index, time in enumerate(minutes)
    ]
    distribution = [
        BreadthBin(
            label=f"{level:+d}%" if level else "0%",
            range=f"{level:+d}% 档" if level else "平盘",
            count=(
                round(750 / (1 + abs(level - 1) ** 1.7))
                if level >= 0
                else round(390 / abs(level) ** 1.6)
            ),
            direction="up" if level > 0 else "down" if level < 0 else "neutral",
        )
        for level in range(10, -11, -1)
    ]

    turnover_points: list[TurnoverPoint] = []
    today = previous = 0.0
    for index, time in enumerate(session_minutes):
        minute = (6.4 + 25 / (index + 4) + 1.7 * sin(index / 5)) * 1e9
        previous += minute * (0.88 + 0.09 * sin(index / 17))
        if index >= len(minutes):
            turnover_points.append(TurnoverPoint(time=time, previous=previous))
            continue
        today += minute
        previous_minute = turnover_points[-1].minute if index else None
        turnover_points.append(
            TurnoverPoint(
                time=time,
                today=today,
                previous=previous,
                minute=minute,
                minute_change=minute - previous_minute
                if previous_minute is not None and slots[index] == slots[index - 1] + 1
                else None,
            )
        )

    funding_points = [
        FlowPoint(
            time=time,
            super_large=(index * 0.12 + sin(index / 12)) * 1e9,
            large=(index * 0.047 + 2 * sin(index / 19)) * 1e9,
            medium=(-index * 0.053 + sin(index / 9)) * 1e9,
            small=(-index * 0.096 + sin(index / 14)) * 1e9,
        )
        for index, time in enumerate(minutes)
    ]
    last_flow = funding_points[-1]
    current_flow = last_flow.model_copy(
        update={
            "main_net": last_flow.super_large
            + last_flow.large
            + last_flow.medium
            + last_flow.small,
            "main_buy_net": -7.8e9,
        }
    )
    events = [
        Anomaly(
            id=f"demo-{index}",
            symbol=stock.symbol,
            name=stock.name,
            time=f"13:{34 - index // 2:02d}:{50 - (index % 2) * 24:02d}",
            kind="stock",
            direction="up" if stock.change_pct and stock.change_pct > 0 else "down",
            label="快速拉升"
            if stock.change_pct and stock.change_pct > 0
            else "快速下跌",
            value=f"{stock.change_pct:+.2f}%" if stock.change_pct is not None else None,
            quote=stock.model_copy(update={"points": []}),
        )
        for index, stock in enumerate([*stocks, *stocks[:4]])
    ]
    events.extend(
        Anomaly(
            id=f"demo-board-{index}",
            symbol=symbol,
            name=name,
            time=time,
            kind="board",
            direction=direction,
            label="加速拉升" if direction == "up" else "快速下跌",
        )
        for index, (symbol, name, time, direction) in enumerate(
            (
                ("sh880472", "证券", "10:16:00", "up"),
                ("sh880491", "半导体", "13:28:00", "down"),
                ("sh880446", "软件服务", "10:02:00", "up"),
                ("sh880476", "医药", "13:20:00", "down"),
                ("sh880456", "电力", "09:48:00", "up"),
                ("sh880453", "通用机械", "11:18:00", "down"),
            )
        )
    )
    return MarketSnapshot(
        source="演示行情",
        generated_at=date,
        trade_date=date.date().isoformat(),
        phase="open",
        demo=True,
        indexes=indexes,
        apac=apac,
        globals=globals_,
        breadth=Breadth(
            feed=feed,
            distribution_feed=feed,
            up=breadth_points[-1].up,
            down=breadth_points[-1].down,
            flat=144,
            points=breadth_points,
            bins=distribution,
        ),
        turnover=Turnover(feed=feed, points=turnover_points),
        funding=Funding(feed=feed, current=current_flow, points=funding_points),
        rankings=Rankings(feed=feed, rising=stocks[:5], falling=stocks[5:]),
        anomalies=Anomalies(
            feed=feed, trade_date=date.date().isoformat(), items=events
        ),
        anomaly_charts=AnomalyCharts(
            trade_date=date.date().isoformat(),
            points={stock.symbol: stock.points for stock in stocks},
        ),
    )
