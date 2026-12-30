"""Run a loopback dashboard with a deterministic analyst. No model or API key."""

from pathlib import Path
from secrets import token_urlsafe

import aiohttp
import uvicorn
from fastapi import BackgroundTasks, FastAPI
from pydantic import BaseModel, Field

from ashboard.analysis import AnalysisStore, Destination
from ashboard.api import analysis
from ashboard.app import create_app
from ashboard.models import AnalysisInput

PORT = 8018
BASE = f"http://127.0.0.1:{PORT}"


class Trigger(BaseModel):
    taskId: str = Field(pattern="^[a-f0-9]{32}$")


def trial_report(data: AnalysisInput):
    peak = max(data.evidence, key=lambda p: data.evidence[p].lots)
    row = data.evidence[peak]
    return {
        "title": "本地试跑 · 成交最多的价位",
        "summary": f"近 {len(data.days)} 个交易日，{peak / 100:.2f} 元成交 {row.lots:,} 手。"
        f"其中近 {data.recent_days} 日占 {row.recent_lots / row.lots:.1%}，全股同期占 {data.recent_share:.1%}。",
        "levels": [
            {
                "id": "peak",
                "kind": "观察",
                "low": peak,
                "high": peak,
                "why": f"近期成交集中倍数为 {row.concentration:.2f} 倍。",
            }
        ],
        "invalid": "本地程序只核对行情和报告往返，未调用模型，也未预测走势。",
    }


async def respond(task_id: str, key: str):
    path = BASE + "/api/analysis/tasks/" + task_id
    async with aiohttp.ClientSession(raise_for_status=True) as client:
        async with client.post(
            path + "/claim",
            headers={"Authorization": f"Bearer {key}"},
            allow_redirects=False,
        ) as result:
            token = result.headers["X-Report-Token"]
            data = AnalysisInput.model_validate_json(await result.read())
        async with client.put(
            path + "/report",
            headers={"Authorization": f"Bearer {token}"},
            json=trial_report(data),
            allow_redirects=False,
        ) as response:
            await response.read()


def trial_app() -> FastAPI:
    """创建本地回环试跑应用，分析任务写入独立目录，使用内置分析师回传报告。"""
    app = create_app()
    db = AnalysisStore(Path(".cache/analysis-trial"), token_urlsafe(), {BASE})
    analyst = Destination(
        id="trial",
        name="本地试跑（无模型）",
        webhook=BASE + "/trial/receive",
        secret=token_urlsafe(),
    )
    db.analysts = [analyst]
    app.dependency_overrides[analysis.store] = lambda: db

    @app.post("/trial/receive", status_code=202)
    async def receive(trigger: Trigger, background: BackgroundTasks):
        background.add_task(respond, trigger.taskId, analyst.secret)

    return app


if __name__ == "__main__":
    uvicorn.run(trial_app(), host="127.0.0.1", port=PORT)
