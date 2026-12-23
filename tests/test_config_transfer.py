import hashlib
import hmac
import unittest
from unittest.mock import patch

from fastapi import FastAPI, WebSocketDisconnect
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession

from ashboard.api import transfer

WS = "/api/config/ws"
SEND = "/api/config/send"
SCREENS = "/api/config/screens"
SECRET = "a" * 64
TRUSTED = {"mode": "trusted", "secret": SECRET, "name": "客厅电视"}
TEXT = '{"version":3,"layout":"tv"}'


class ConfigTransferTest(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(transfer.router)
        self.client = self.enterContext(TestClient(app))
        self.addCleanup(transfer.failures.clear)

    def temporary(self, socket: WebSocketTestSession):
        socket.send_json({"mode": "temporary"})
        message = socket.receive_json()
        self.assertEqual(message["event"], "code")
        self.assertRegex(message["data"], r"^[0-9]{6}$")
        return {"code": message["data"], "config": TEXT}

    def assert_closed(self, socket: WebSocketTestSession, code=1000):
        with self.assertRaises(WebSocketDisconnect) as error:
            socket.receive_json()
        self.assertEqual(error.exception.code, code)

    def test_target_and_single_use(self):
        with (
            self.client.websocket_connect(WS) as first,
            self.client.websocket_connect(WS) as second,
        ):
            a = self.temporary(first)
            b = self.temporary(second)
            self.assertNotEqual(a["code"], b["code"])
            b["config"] = '{"version":3,"watchlist":[]}'
            self.assertEqual(self.client.post(SEND, json=b).status_code, 204)
            self.assertEqual(self.client.post(SEND, json=b).status_code, 404)
            self.assertEqual(self.client.post(SEND, json=a).status_code, 204)
            for socket, message in ((first, a), (second, b)):
                self.assertEqual(
                    socket.receive_json(),
                    {"event": "config", "data": message["config"]},
                )
                self.assert_closed(socket)

    def test_close_or_expire(self):
        with self.client.websocket_connect(WS) as socket:
            a = self.temporary(socket)
        self.assertFalse(transfer.receivers)
        self.assertEqual(self.client.post(SEND, json=a).status_code, 404)
        with (
            patch.object(transfer, "LIFETIME", 0),
            self.client.websocket_connect(WS) as socket,
        ):
            b = self.temporary(socket)
            self.assertEqual(socket.receive_json(), {"event": "expired"})
            self.assert_closed(socket)
        self.assertEqual(self.client.post(SEND, json=b).status_code, 404)

    def screen(self, socket: WebSocketTestSession, secret=SECRET):
        socket.send_json({**TRUSTED, "secret": secret})
        key = hashlib.sha256(bytes.fromhex(secret)).hexdigest()
        self.assertEqual(socket.receive_json(), {"event": "registered", "data": key})
        self.assertEqual(self.client.get(SCREENS).json(), {key: TRUSTED["name"]})
        return f"{SCREENS}/{key}"

    def test_screen_pairing_and_reconnect(self):
        with self.client.websocket_connect(WS) as socket:
            path = self.screen(socket)
            for _ in range(2):
                self.assertEqual(self.client.post(path + "/request").status_code, 204)
            message = socket.receive_json()
            self.assertEqual(message["event"], "pairing")
            self.assertRegex(message["data"], r"^[0-9]{6}$")
            pairing = {"code": message["data"]}
            token = self.client.post(path + "/pair", json=pairing).json()
            self.assertEqual(
                token,
                hmac.digest(bytes.fromhex(SECRET), b"ashboard:send", "sha256").hex(),
            )
            self.assertEqual(
                socket.receive_json(), {"event": "paired", "data": TRUSTED["name"]}
            )
            self.assertEqual(
                self.client.post(path + "/pair", json=pairing).status_code, 403
            )
            self.assertEqual(self.client.post(path + "/request").status_code, 429)
        self.assertEqual(self.client.get(SCREENS).json(), {})
        body = {"token": token, "config": TEXT}
        self.assertEqual(self.client.post(path + "/send", json=body).status_code, 404)
        with self.client.websocket_connect(WS) as socket:
            self.assertEqual(self.screen(socket), path)
            for text in (TEXT, "另一份配置"):
                body["config"] = text
                self.assertEqual(
                    self.client.post(path + "/send", json=body).status_code, 204
                )
                self.assertEqual(
                    socket.receive_json(), {"event": "config", "data": text}
                )
        with self.client.websocket_connect(WS) as socket:
            rotated = self.screen(socket, "b" * 64)
            self.assertEqual(
                self.client.post(rotated + "/send", json=body).status_code, 403
            )

    def test_expired_pairing_and_shared_failure_limit(self):
        with self.client.websocket_connect(WS) as socket:
            path = self.screen(socket)
            with patch.object(transfer, "LIFETIME", 0):
                self.client.post(path + "/request")
            pairing = {"code": socket.receive_json()["data"]}
            self.assertEqual(
                self.client.post(path + "/pair", json=pairing).status_code, 403
            )
            message = {"code": "000000", "config": TEXT}
            for _ in range(transfer.FAILURE_LIMIT - 1):
                self.assertEqual(self.client.post(SEND, json=message).status_code, 404)
            self.assertEqual(self.client.post(SEND, json=message).status_code, 429)
            self.assertEqual(
                self.client.post(path + "/pair", json=pairing).status_code, 429
            )

    def test_invalid_first_frame(self):
        for data in (
            None,
            {"mode": "other"},
            {"mode": "temporary", "secret": SECRET},
            {"mode": "trusted"},
            {**TRUSTED, "secret": "z" * 64},
            {**TRUSTED, "name": "  "},
            {**TRUSTED, "name": "x" * 33},
        ):
            with (
                self.subTest(data=data),
                self.assertLogs(transfer.log, "WARNING") as logs,
            ):
                with self.client.websocket_connect(WS) as socket:
                    if data is None:
                        socket.send_text("{")
                    else:
                        socket.send_json(data)
                    self.assert_closed(socket, 1008)
                self.assertNotIn(SECRET, str(logs.output))
        self.assertFalse(transfer.screens)
        self.assertFalse(transfer.receivers)

    def test_first_frame_timeout(self):
        with (
            patch.object(transfer, "FIRST_FRAME_TIMEOUT", 0),
            self.assertLogs(transfer.log, "WARNING") as logs,
        ):
            with self.client.websocket_connect(WS) as socket:
                self.assert_closed(socket, 1008)
        self.assertIn("超时", str(logs.output))
