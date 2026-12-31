"""A stock report and its immutable, close-of-session evidence."""

import asyncio
import gzip
import os
from collections import Counter
from collections.abc import AsyncIterator
from contextlib import suppress
from datetime import datetime, timedelta
from pathlib import Path
from secrets import token_hex
from urllib.parse import urlsplit

from pydantic import TypeAdapter

from ashboard.cache_utils import atomic_write
from ashboard.calendar import SHANGHAI
from ashboard.constants import ANALYSIS_DAYS
from ashboard.models import (
    AnalysisDay,
    AnalysisInput,
    AnalysisReport,
    AnalysisRequest,
    AnalysisState,
    AnalysisTask,
    Analyst,
    PriceDay,
    PriceEvidence,
    VolumeCandle,
)

ANALYSIS_RECENT = 5
ANALYSIS_TIMEOUT = timedelta(minutes=30)

ANALYSIS_DIR = Path(
    os.getenv("ASHBOARD_ANALYSIS_DIR", Path.home() / ".local/share/ashboard/analysis")
)
ACTIVE = {"preparing", "sending", "waiting", "claimed"}


class AnalysisError(ValueError):
    """A message safe to include in the visible task record."""


class Destination(Analyst):
    webhook: str
    secret: str


_destinations = TypeAdapter(list[Destination])


def origin(url: str) -> str:
    """校验 Webhook 地址并提取协议、主机和端口，供允许列表比对。"""
    parts = urlsplit(url)
    if (
        parts.scheme not in {"http", "https"}
        or not parts.hostname
        or parts.username is not None
        or parts.fragment
        or "\\" in url
        or any(c.isspace() for c in url)
    ):
        raise ValueError("Webhook 地址无效")
    return f"{parts.scheme}://{parts.netloc}"


def freeze(
    task: AnalysisTask, candles: list[VolumeCandle], profiles: list[PriceDay]
) -> AnalysisInput:
    """核对日线与分价数据后生成分析输入，价格以分计，成交量以手计。数据不齐时拒绝派发。"""
    bars = {bar.date: bar for bar in candles}
    dates = [row.date for row in profiles]
    if (
        len(dates) != ANALYSIS_DAYS
        or dates != sorted(set(dates))
        or dates[-1] != task.request.as_of
    ):
        raise AnalysisError(
            f"截至 {task.request.as_of} 的行情不足 {ANALYSIS_DAYS} 个完整交易日"
        )
    days = []
    for row in profiles:
        bar = bars.get(row.date)
        if not bar or row.state != "ready" or row.close != bar.close or not row.cells:
            raise AnalysisError(f"{row.date} 无成交或分价数据不完整")
        prices = {
            price: sum(sum(lots) for lots in slots.values())
            for price, slots in row.cells.items()
        }
        days.append(
            AnalysisDay(
                date=row.date,
                open=bar.open,
                high=bar.high,
                low=bar.low,
                close=bar.close,
                vol=sum(prices.values()),
                prices=prices,
            )
        )
    total: Counter[int] = Counter()
    recent: Counter[int] = Counter()
    for day in days:
        total.update(day.prices)
    for day in days[-ANALYSIS_RECENT:]:
        recent.update(day.prices)
    share = recent.total() / total.total()
    return AnalysisInput(
        task_id=task.id,
        request=task.request,
        days=days,
        recent_days=ANALYSIS_RECENT,
        recent_share=share,
        evidence={
            price: PriceEvidence(
                lots=lots,
                recent_lots=recent[price],
                concentration=recent[price] / lots / share,
            )
            for price, lots in total.items()
        },
    )


class AnalysisStore:
    """Small task records are serialized on the single server event loop."""

    def __init__(self, directory: Path, admin: str, origins: set[str]):
        self.directory = directory
        self.admin = admin
        self.origins = origins
        self.config = directory / "analysts.json"
        self.analysts = (
            _destinations.validate_json(self.config.read_bytes())
            if self.config.exists()
            else []
        )
        self.tasks: dict[str, AnalysisTask] = {}
        self._activity = asyncio.Event()
        for path in (directory / "tasks").glob("*.json"):
            task = AnalysisTask.model_validate_json(path.read_bytes())
            self.tasks[task.id] = task
            if task.state == "preparing":
                self.update(task, "failed", error="行情准备中断，请重新分析")

    @property
    def enabled(self) -> bool:
        return bool(self.admin and self.origins)

    def configure(self, analysts: list[Destination]) -> None:
        atomic_write(self.config, _destinations.dump_json(analysts))
        self.analysts = analysts

    def save(self, task: AnalysisTask) -> AnalysisTask:
        """持久化任务，新增任务或活跃状态改变时唤醒订阅者。"""
        path = self.directory / "tasks" / f"{task.id}.json"
        atomic_write(path, task.model_dump_json().encode())
        previous = self.tasks.get(task.id)
        self.tasks[task.id] = task
        if not previous or (previous.state in ACTIVE) != (task.state in ACTIVE):
            self._activity.set()
            self._activity = asyncio.Event()
        return task

    async def active_symbols(self) -> AsyncIterator[list[str]]:
        """首次及活跃股票集合变化时推送代码列表，到期时自动重新检查。"""
        previous = None
        while True:
            tasks = [t for t in self.tasks.values() if self.current(t).state in ACTIVE]
            symbols = sorted({t.request.symbol for t in tasks})
            deadline = min((t.expires for t in tasks), default=None)
            changed = self._activity
            if symbols != previous:
                previous = symbols
                yield symbols
            # An abandoned task can expire without a webhook or a dashboard request.
            delay = (
                (deadline - datetime.now(SHANGHAI)).total_seconds()
                if deadline
                else None
            )
            with suppress(TimeoutError):
                async with asyncio.timeout(delay):
                    await changed.wait()

    def update(
        self,
        task: AnalysisTask,
        state: AnalysisState,
        *,
        error: str | None = None,
        report: AnalysisReport | None = None,
    ) -> AnalysisTask:
        return self.save(
            task.model_copy(update={"state": state, "error": error, "report": report})
        )

    def current(self, task: AnalysisTask) -> AnalysisTask:
        """检查传入的任务是否超时，过期时将新状态写回磁盘。"""
        if task.state in ACTIVE and datetime.now(SHANGHAI) >= task.expires:
            return self.update(task, "expired")
        return task

    def history(self, symbol: str) -> list[AnalysisTask]:
        return sorted(
            (
                self.current(t)
                for t in self.tasks.values()
                if t.request.symbol == symbol
            ),
            key=lambda t: t.created,
            reverse=True,
        )

    def create(self, request: AnalysisRequest, analyst: Analyst) -> AnalysisTask:
        now = datetime.now(SHANGHAI)
        return self.save(
            AnalysisTask(
                request=request,
                id=token_hex(16),
                analyst=analyst.name,
                created=now,
                expires=now + ANALYSIS_TIMEOUT,
                state="preparing",
            )
        )

    def snapshot_path(self, task: AnalysisTask) -> Path:
        return self.directory / "tasks" / f"{task.id}.json.gz"

    def snapshot(self, task: AnalysisTask) -> AnalysisInput:
        return AnalysisInput.model_validate_json(
            gzip.decompress(self.snapshot_path(task).read_bytes())
        )

    def archive(
        self, task: AnalysisTask, candles: list[VolumeCandle], profiles: list[PriceDay]
    ) -> None:
        """校验并压缩保存任务行情，供领取任务和事后查看时读取同一份数据。"""
        data = freeze(task, candles, profiles)
        atomic_write(
            self.snapshot_path(task), gzip.compress(data.model_dump_json().encode())
        )
