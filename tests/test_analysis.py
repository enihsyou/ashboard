import asyncio
import json
import unittest
from contextlib import aclosing
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from ashboard.analysis import AnalysisStore
from ashboard.api import analysis
from ashboard.models import AnalysisRequest, Analyst, PriceDay, VolumeCandle

ROOT = "/api/analysis"
TASKS = ROOT + "/tasks"
ANALYSTS = ROOT + "/analysts"
DASHBOARD = {"X-Ashboard": "analysis"}
ADMIN = {"Authorization": "Bearer test-admin"}
REPORT = {
    "title": "成交重心上移",
    "summary": "近五日成交集中在 4.21 元。",
    "levels": [
        {"id": "watch", "low": 421, "high": 421, "why": "近期集中", "kind": "观察"}
    ],
    "invalid": "跌破 4.17 元失效",
}


def sample():
    path = Path(__file__).parents[1] / "web/src/analysis-demo/unicom.json"
    days = json.loads(path.read_bytes())[-20:]
    candles = [
        VolumeCandle(
            date=date.fromisoformat(d["date"]),
            open=d["open"],
            high=d["high"],
            low=d["low"],
            close=d["close"],
            volume_lots=d["vol"],
            amount=0,
        )
        for d in days
    ]
    profiles = [
        PriceDay(
            date=bar.date,
            close=bar.close,
            state="ready",
            cells={int(p): {1: [lots]} for p, lots in d["prices"].items()},
        )
        for d, bar in zip(days, candles)
    ]
    return candles, profiles


class AnalysisTest(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.deliveries = []
        deliveries = self.deliveries

        class Webhook(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                deliveries.append((self.headers["Idempotency-Key"], body))
                self.send_response(202 if self.path == "/private" else 302)
                self.send_header("Location", "/private")
                self.end_headers()

            def log_message(self, format, *args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Webhook)
        self.addCleanup(server.server_close)
        thread = Thread(target=server.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        self.origin = f"http://127.0.0.1:{server.server_port}"
        self.candles, self.rows = sample()
        series = SimpleNamespace(candles=AsyncMock(return_value=self.candles))
        queries = SimpleNamespace(
            series={"sh600050": series, "sh000001": series, "sz000001": series},
            profiles=SimpleNamespace(read=AsyncMock(return_value=self.rows)),
        )
        self.enterContext(
            patch.object(analysis, "source", SimpleNamespace(queries=queries))
        )
        self.reopen()
        self.key = self.register("量价", "/private")
        response = self.client.get(ANALYSTS)
        self.assertNotIn("private", response.text)
        self.assertNotIn(self.key, response.text)
        self.body = {
            "symbol": "sh600050",
            "as_of": "2026-12-25",
            "horizon": 5,
            "analyst_id": response.json()["analysts"][0]["id"],
        }

    def reopen(self):
        self.db = AnalysisStore(self.directory, "test-admin", {self.origin})
        app = FastAPI()
        app.include_router(analysis.router)
        app.dependency_overrides[analysis.store] = lambda: self.db
        self.client = self.enterContext(TestClient(app))

    def register(self, name, path):
        result = self.client.post(
            ANALYSTS, headers=ADMIN, json={"name": name, "webhook": self.origin + path}
        )
        return result.json()["secret"]

    def start(self, **changes):
        result = self.client.post(TASKS, headers=DASHBOARD, json=self.body | changes)
        self.assertEqual(result.status_code, 202, result.text)
        return TASKS + "/" + result.json()["id"]

    def claim(self, path):
        result = self.client.post(
            path + "/claim", headers={"Authorization": "Bearer " + self.key}
        )
        self.assertEqual(result.status_code, 200, result.text)
        return result.json(), {
            "Authorization": "Bearer " + result.headers["X-Report-Token"]
        }

    def test_close_reopen_claim_and_idempotent_report(self):
        path = self.start()
        self.assertEqual(self.start(), path)
        task = self.client.get(path).json()
        self.assertEqual(task["request"], self.body)
        self.assertNotIn("error", task)
        self.assertNotIn("report", task)
        schema = self.client.get("/openapi.json").json()["components"]["schemas"][
            "AnalysisTask"
        ]
        self.assertTrue({"error", "report"}.isdisjoint(schema["required"]))
        self.assertEqual(len(self.deliveries), 1)
        task_id, body = self.deliveries[0]
        self.assertEqual(
            body,
            {
                "taskId": task_id,
                "symbol": "sh600050",
                "asOf": "2026-12-25",
                "version": 1,
                "horizon": 5,
            },
        )
        self.assertEqual(self.client.get(path).json()["state"], "waiting")
        self.client.close()
        self.rows.clear()
        self.candles.clear()
        self.reopen()
        data, auth = self.claim(path)
        self.assertEqual(data["request"], self.body)
        self.assertEqual(self.claim(path), (data, auth))
        self.assertEqual(self.client.get(path).json()["state"], "claimed")
        self.assertEqual(len(data["days"]), 20)
        self.assertEqual(data["days"][-1]["date"], body["asOf"])
        self.assertEqual(data["evidence"]["421"]["lots"], 1975824)
        self.assertAlmostEqual(data["evidence"]["421"]["concentration"], 4.02, places=2)
        self.assertAlmostEqual(data["recent_share"], 0.186, places=3)
        for _ in range(2):
            result = self.client.put(path + "/report", headers=auth, json=REPORT)
            self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(
            self.client.put(
                path + "/report", headers=auth, json=REPORT | {"title": "替换"}
            ).status_code,
            409,
        )
        self.reopen()
        history = self.client.get(TASKS, params={"symbol": "sh600050"}).json()
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["report"], REPORT)
        self.assertEqual(self.client.get(path + "/snapshot").json(), data)

    def test_bound_credentials_invalid_reports_and_late_delivery(self):
        path = self.start()
        other = self.register("短线", "/other")
        denied = self.client.post(
            path + "/claim", headers={"Authorization": "Bearer " + other}
        )
        self.assertEqual(denied.status_code, 403)
        _, auth = self.claim(path)
        second = self.start(horizon=10)
        _, second_auth = self.claim(second)
        self.assertEqual(
            self.client.put(second + "/report", headers=auth, json=REPORT).status_code,
            403,
        )
        level = REPORT["levels"][0]
        for changes in (
            {"symbol": "sh600051"},
            {"levels": [level, level]},
            {"levels": [level | {"low": 422}]},
        ):
            self.assertEqual(
                self.client.put(
                    path + "/report", headers=auth, json=REPORT | changes
                ).status_code,
                422,
            )
        self.assertEqual(
            self.client.delete(path, headers=DASHBOARD).json()["state"], "cancelled"
        )
        self.assertEqual(
            self.client.put(path + "/report", headers=auth, json=REPORT).status_code,
            409,
        )
        task = self.db.tasks[second.split("/")[-1]]
        task.expires = task.created - timedelta(seconds=1)
        self.assertEqual(
            self.client.put(
                second + "/report", headers=second_auth, json=REPORT
            ).status_code,
            409,
        )
        self.assertEqual(self.client.get(second).json()["state"], "expired")

    def test_missing_or_misaligned_data_never_dispatches(self):
        self.rows[3].state = "missing"
        task = self.client.get(self.start()).json()
        self.assertEqual(task["state"], "failed")
        self.assertIn(self.rows[3].date.isoformat(), task["error"])
        self.rows[3].state = "ready"
        self.assertEqual(
            self.client.get(self.start(as_of="2026-12-24")).json()["state"], "failed"
        )
        self.assertEqual(self.deliveries, [])

    def test_remove_analyst_keeps_reports_and_revokes_access(self):
        analyst = ANALYSTS + "/" + self.body["analyst_id"]
        path = self.start()
        data, auth = self.claim(path)
        self.assertEqual(self.client.delete(analyst, headers=ADMIN).status_code, 409)
        self.assertEqual(
            self.client.put(path + "/report", headers=auth, json=REPORT).status_code,
            200,
        )
        self.assertEqual(self.client.delete(analyst, headers=ADMIN).status_code, 200)
        self.reopen()
        self.assertEqual(self.client.get(ANALYSTS).json()["analysts"], [])
        self.assertEqual(self.client.get(path).json()["report"], REPORT)
        self.assertEqual(self.client.get(path + "/snapshot").json(), data)
        self.assertEqual(
            self.client.post(TASKS, headers=DASHBOARD, json=self.body).status_code, 409
        )
        self.assertEqual(len(self.deliveries), 1)

    def test_rename_keeps_credentials_and_original_report_credit(self):
        url = ANALYSTS + "/" + self.body["analyst_id"]
        original = self.start()
        self.register("短线", "/other")
        body = {"name": " 新名称 "}
        for headers, changes, status in (
            ({"Authorization": "Bearer wrong"}, body, 403),
            (ADMIN, {"name": " 短线 "}, 409),
            (ADMIN, {"name": " "}, 422),
            (ADMIN, body | {"webhook": self.origin}, 422),
            (ADMIN, body, 200),
        ):
            result = self.client.patch(url, headers=headers, json=changes)
            self.assertEqual(result.status_code, status, result.text)
            self.assertNotIn(self.key, result.text)
        self.reopen()
        self.assertEqual(self.client.get(original).json()["analyst"], "量价")
        _, auth = self.claim(original)
        self.client.put(
            original + "/report", headers=auth, json=REPORT
        ).raise_for_status()
        new = self.start()
        self.assertEqual(self.client.get(new).json()["analyst"], "新名称")
        self.claim(new)

    def test_report_index_across_stocks_after_removal(self):
        reports = ROOT + "/reports"
        first = self.start()
        self.assertEqual(self.client.get(reports).json(), [])
        _, auth = self.claim(first)
        self.client.put(first + "/report", headers=auth, json=REPORT).raise_for_status()
        second = self.start(symbol="sz000001", horizon=10)
        _, auth = self.claim(second)
        self.client.put(
            second + "/report", headers=auth, json=REPORT
        ).raise_for_status()
        cancelled = self.start()
        self.client.delete(cancelled, headers=DASHBOARD).raise_for_status()
        self.client.delete(
            ANALYSTS + "/" + self.body["analyst_id"], headers=ADMIN
        ).raise_for_status()
        self.reopen()
        self.db.admin = ""
        result = self.client.get(reports)
        self.assertEqual(result.headers["Cache-Control"], "no-store")
        entries = result.json()
        self.assertEqual([TASKS + "/" + e["id"] for e in entries], [second, first])
        self.assertEqual(
            [e["request"]["symbol"] for e in entries], ["sz000001", "sh600050"]
        )
        self.assertEqual(entries[0]["request"]["horizon"], 10)
        self.assertEqual(entries[1]["title"], REPORT["title"])
        self.assertNotIn("summary", result.text)
        self.assertNotIn(self.key, result.text)
        self.assertNotIn(self.origin, result.text)
        self.assertEqual(
            self.client.get(first + "/snapshot").json()["request"]["symbol"], "sh600050"
        )

    def test_configuration_and_redirects(self):
        body = {"name": "外部", "webhook": "https://example.invalid/hook"}
        self.assertEqual(
            self.client.post(ANALYSTS, headers=ADMIN, json=body).status_code, 400
        )
        self.assertEqual(
            self.client.post(
                ANALYSTS, headers={"Authorization": "Bearer wrong"}, json=body
            ).status_code,
            403,
        )
        self.assertEqual(self.client.post(TASKS, json=self.body).status_code, 422)
        self.register("跳转", "/redirect")
        analyst = self.db.analysts[-1]
        task = self.client.get(self.start(analyst_id=analyst.id)).json()
        self.assertEqual(task["state"], "failed")
        self.assertEqual(len(self.deliveries), 1)
        self.assertEqual(
            self.client.delete(ANALYSTS + "/" + analyst.id, headers=ADMIN).status_code,
            200,
        )


class AnalysisActivityTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = Path(self.enterContext(TemporaryDirectory()))
        self.db = AnalysisStore(directory, "", set())
        self.analyst = Analyst(id="trial", name="量价")
        self.request = AnalysisRequest(
            symbol="sh600050",
            as_of=date(2026, 12, 25),
            horizon=5,
            analyst_id=self.analyst.id,
        )

    async def test_publish_only_changes_to_active_symbols(self):
        stream = await self.enterAsyncContext(aclosing(analysis.active(self.db)))
        async with asyncio.timeout(2):
            self.assertEqual((await anext(stream)).data, [])
            first = self.db.create(self.request, self.analyst)
            self.assertEqual((await anext(stream)).data, ["sh600050"])
            second = self.db.create(
                self.request.model_copy(update={"horizon": 10}), self.analyst
            )
            self.db.update(first, "cancelled")
            other = self.db.create(
                self.request.model_copy(update={"symbol": "sz000001"}), self.analyst
            )
            self.assertEqual((await anext(stream)).data, ["sh600050", "sz000001"])
            self.db.update(second, "claimed")
            self.db.update(other, "failed")
            self.assertEqual((await anext(stream)).data, ["sh600050"])
            self.db.update(second, "completed")
            self.assertEqual((await anext(stream)).data, [])

    async def test_expire_without_a_status_request(self):
        task = self.db.create(self.request, self.analyst)
        task.expires = task.created + timedelta(milliseconds=100)
        stream = await self.enterAsyncContext(aclosing(analysis.active(self.db)))
        async with asyncio.timeout(2):
            self.assertEqual((await anext(stream)).data, ["sh600050"])
            self.assertEqual((await anext(stream)).data, [])
            self.assertEqual(self.db.tasks[task.id].state, "expired")
