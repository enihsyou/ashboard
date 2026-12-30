"""Dashboard requests and the external analyst's claim/report protocol."""

import asyncio
import hmac
import logging
import os
from collections.abc import AsyncGenerator
from datetime import datetime
from functools import cache
from re import fullmatch
from secrets import compare_digest, token_hex, token_urlsafe
from typing import Annotated

import aiohttp
from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Response
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel, ConfigDict, Field

from ashboard.analysis import (
    ACTIVE,
    ANALYSIS_DIR,
    AnalysisError,
    AnalysisStore,
    Destination,
    origin,
)
from ashboard.api.shared import source
from ashboard.calendar import MAINLAND, SHANGHAI
from ashboard.constants import ANALYSIS_DAYS, HTTP_TIMEOUT
from ashboard.instruments import SHANGHAI_INDEX, STOCK_SYMBOL
from ashboard.models import (
    AnalysisInput,
    AnalysisReport,
    AnalysisReportEntry,
    AnalysisRequest,
    AnalysisTask,
    Analyst,
    AnalystList,
)

log = logging.getLogger(__name__)


async def no_cache(response: Response):
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/api/analysis", dependencies=[Depends(no_cache)])


@cache
def storage() -> AnalysisStore:
    return AnalysisStore(
        ANALYSIS_DIR,
        os.getenv("ASHBOARD_ANALYSIS_ADMIN", ""),
        {
            s.strip().rstrip("/")
            for s in os.getenv("ASHBOARD_ANALYSIS_ORIGINS", "").split(",")
            if s.strip()
        },
    )


async def store() -> AnalysisStore:
    return storage()


Store = Annotated[AnalysisStore, Depends(store)]
Authorization = Annotated[str, Header(alias="Authorization")]
# A cross-origin form cannot start or cancel a paid analysis.
Dashboard = Annotated[str, Header(alias="X-Ashboard", pattern="^analysis$")]


def authorize(header: str, secret: str):
    if not secret or not compare_digest(header.encode(), f"Bearer {secret}".encode()):
        raise HTTPException(403, "凭据无效")


def analyst_for(db: AnalysisStore, analyst_id: str) -> Destination:
    analyst = next((item for item in db.analysts if item.id == analyst_id), None)
    if not db.enabled or not analyst or origin(analyst.webhook) not in db.origins:
        raise HTTPException(409, "分析服务不可用")
    return analyst


def lookup(db: AnalysisStore, task_id: str) -> AnalysisTask:
    """查找任务并处理到期状态，任务不存在时返回 HTTP 404。"""
    task = db.tasks.get(task_id)
    if not task:
        raise HTTPException(404, "找不到分析任务")
    return db.current(task)


@router.get("/analysts")
async def analysts(db: Store) -> AnalystList:
    return AnalystList(
        enabled=db.enabled,
        analysts=[Analyst(id=a.id, name=a.name) for a in db.analysts],
    )


class AnalystName(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=24)

    def check_available(self, db: AnalysisStore, current_id: str | None = None):
        if any(a.name == self.name and a.id != current_id for a in db.analysts):
            raise HTTPException(409, "分析师名称已存在")


class Registration(AnalystName):
    webhook: str = Field(min_length=1, max_length=2048)


@router.post("/analysts")
async def register(
    body: Registration, db: Store, authorization: Authorization
) -> dict[str, str]:
    authorize(authorization, db.admin)
    try:
        allowed = origin(body.webhook) in db.origins
    except ValueError:
        allowed = False
    if not allowed:
        raise HTTPException(400, "Webhook 地址不在允许的服务范围内")
    body.check_available(db)
    analyst = Destination(
        id=token_hex(12), name=body.name, webhook=body.webhook, secret=token_urlsafe(32)
    )
    db.configure([*db.analysts, analyst])
    return {"secret": analyst.secret}


@router.patch("/analysts/{analyst_id}")
async def rename(
    analyst_id: str, body: AnalystName, db: Store, authorization: Authorization
) -> None:
    authorize(authorization, db.admin)
    if not any(a.id == analyst_id for a in db.analysts):
        raise HTTPException(404, "找不到分析师")
    body.check_available(db, analyst_id)
    db.configure(
        [
            a.model_copy(update={"name": body.name}) if a.id == analyst_id else a
            for a in db.analysts
        ]
    )


@router.delete("/analysts/{analyst_id}")
async def remove(analyst_id: str, db: Store, authorization: Authorization) -> None:
    authorize(authorization, db.admin)
    if any(
        db.current(t).state in ACTIVE
        for t in db.tasks.values()
        if t.analyst_id == analyst_id
    ):
        raise HTTPException(409, "请先结束该分析师的任务")
    db.configure([a for a in db.analysts if a.id != analyst_id])


async def prepare(db: AnalysisStore, task: AnalysisTask):
    """确认任务截止日为最近收盘日，收集并归档分析所需的完整行情。"""
    series = source.queries.series
    candles, index = await asyncio.gather(
        series.get(task.symbol).candles(), series.get(SHANGHAI_INDEX).candles()
    )
    if not candles or not index:
        raise AnalysisError("日 K 暂不可用")
    now = datetime.now(SHANGHAI)
    closed = [bar for bar in index if MAINLAND.is_closed_day(bar.date, now)]
    if not closed or closed[-1].date != task.as_of:
        raise AnalysisError("行情截止日与最近收盘日不一致，请刷新后重试")
    history = [bar for bar in candles if bar.date <= task.as_of]
    if not history:
        raise AnalysisError("缺少已收盘行情")
    profiles = await source.queries.profiles.read(
        task.symbol, history, closed, now, ANALYSIS_DAYS
    )
    await asyncio.to_thread(db.archive, task, history, profiles)


async def deliver(db: AnalysisStore, task: AnalysisTask, analyst: Destination):
    """先归档再通知分析师，回执到达时保留已经领取或完成的状态。"""
    try:
        await prepare(db, task)
        if lookup(db, task.id).state != "preparing":
            return
        db.update(task, "sending")
        payload = {
            "version": 1,
            "taskId": task.id,
            "symbol": task.symbol,
            "asOf": task.as_of.isoformat(),
            "horizon": task.horizon,
        }
        async with aiohttp.ClientSession(
            timeout=aiohttp.ClientTimeout(total=HTTP_TIMEOUT)
        ) as client:
            async with client.post(
                analyst.webhook,
                json=payload,
                headers={"Idempotency-Key": task.id},
                allow_redirects=False,
            ) as response:
                if not 200 <= response.status < 300:
                    raise AnalysisError(f"分析服务拒绝请求（HTTP {response.status}）")
        # A fast receiver may have claimed or even completed the task before replying.
        current = lookup(db, task.id)
        if current.state == "sending":
            db.update(current, "waiting")
    except Exception as exc:
        current = lookup(db, task.id)
        # HTTP exceptions may include the secret URL.
        log.warning("Analysis %s %s: %s", task.id, current.state, type(exc).__name__)
        if current.state in {"preparing", "sending"}:
            message = (
                "无法发送分析请求" if current.state == "sending" else "行情准备失败"
            )
            db.update(
                current,
                "failed",
                error=str(exc) if isinstance(exc, AnalysisError) else message,
            )


@router.post("/tasks", status_code=202)
async def start(
    body: AnalysisRequest, db: Store, dashboard: Dashboard, background: BackgroundTasks
) -> AnalysisTask:
    if not fullmatch(STOCK_SYMBOL, body.symbol) or not MAINLAND.is_closed_day(
        body.as_of, datetime.now(SHANGHAI)
    ):
        raise HTTPException(400, "请选择已收盘的沪深股票行情")
    analyst = analyst_for(db, body.analyst_id)
    for task in db.history(body.symbol):
        if task.state in ACTIVE and (task.analyst_id, task.as_of, task.horizon) == (
            analyst.id,
            body.as_of,
            body.horizon,
        ):
            return task
    task = db.create(body, analyst)
    background.add_task(deliver, db, task, analyst)
    return task


@router.get("/active/events", response_class=EventSourceResponse)
async def active(db: Store) -> AsyncGenerator[ServerSentEvent]:
    async for symbols in db.active_symbols():
        yield ServerSentEvent(data=symbols)


@router.get("/tasks")
async def history(symbol: str, db: Store) -> list[AnalysisTask]:
    return db.history(symbol)


@router.get("/reports")
async def reports(db: Store) -> list[AnalysisReportEntry]:
    entries = [
        AnalysisReportEntry(
            id=t.id,
            symbol=t.symbol,
            analyst_id=t.analyst_id,
            analyst=t.analyst,
            as_of=t.as_of,
            horizon=t.horizon,
            created=t.created,
            title=t.report.title,
        )
        for t in db.tasks.values()
        if t.state == "completed" and t.report
    ]
    return sorted(entries, key=lambda entry: entry.created, reverse=True)


@router.get("/tasks/{task_id}")
async def status(task_id: str, db: Store) -> AnalysisTask:
    return lookup(db, task_id)


@router.delete("/tasks/{task_id}")
async def cancel(task_id: str, db: Store, dashboard: Dashboard) -> AnalysisTask:
    task = lookup(db, task_id)
    if task.state not in ACTIVE:
        return task
    return db.update(task, "cancelled")


@router.get("/tasks/{task_id}/snapshot")
async def snapshot(task_id: str, db: Store) -> AnalysisInput:
    task = lookup(db, task_id)
    if task.state != "completed":
        raise HTTPException(409, "报告尚未完成")
    return await asyncio.to_thread(db.snapshot, task)


def report_key(analyst: Destination, task: AnalysisTask) -> str:
    """生成绑定分析师和任务的报告提交凭据，领取任务时使用分析师原凭据。"""
    return hmac.digest(analyst.secret.encode(), task.id.encode(), "sha256").hex()


@router.post("/tasks/{task_id}/claim")
async def claim(
    task_id: str, db: Store, authorization: Authorization, response: Response
) -> AnalysisInput:
    task = lookup(db, task_id)
    analyst = analyst_for(db, task.analyst_id)
    authorize(authorization, analyst.secret)
    if task.state not in {"sending", "waiting", "claimed"}:
        raise HTTPException(409, "任务不可领取")
    data = await asyncio.to_thread(db.snapshot, task)
    task = lookup(db, task_id)
    if task.state in {"sending", "waiting"}:
        db.update(task, "claimed")
    elif task.state != "claimed":
        raise HTTPException(409, "任务已结束")
    response.headers["X-Report-Token"] = report_key(analyst, task)
    return data


@router.put("/tasks/{task_id}/report")
async def submit(
    task_id: str, report: AnalysisReport, db: Store, authorization: Authorization
) -> AnalysisTask:
    task = lookup(db, task_id)
    authorize(authorization, report_key(analyst_for(db, task.analyst_id), task))
    if task.state == "completed" and task.report == report:
        return task
    if task.state != "claimed":
        raise HTTPException(409, "任务已结束或尚未领取")
    return db.update(task, "completed", report=report)
