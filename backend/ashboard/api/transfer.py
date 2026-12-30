"""Manual configuration transfers between pages on this instance."""

import asyncio
import hashlib
import hmac
import logging
import secrets
from collections import deque
from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import dataclass, field
from time import monotonic
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel, Field, StringConstraints, TypeAdapter, ValidationError

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/config")
failures: deque[float] = deque()
LIFETIME = 120
FAILURE_WINDOW = 60
FAILURE_LIMIT = 10
PAIRING_COOLDOWN = 10
EVENT_QUEUE_SIZE = 8
CONFIG_MAX_LENGTH = 262144
NAME_MAX_LENGTH = 32
FIRST_FRAME_TIMEOUT = 10
CODE_SPACE = 1_000_000


Code = Annotated[str, Field(pattern=r"^[0-9]{6}$")]
ConfigText = Annotated[str, Field(min_length=1, max_length=CONFIG_MAX_LENGTH)]
Key = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


class CodeDelivery(BaseModel):
    code: Code
    config: ConfigText


def check_limit() -> None:
    """按实例检查接收码和配对码的累计失败次数，超限时返回 HTTP 429。"""
    # A guess targets every open code, so limit misses across the whole instance.
    now = monotonic()
    while failures and now - failures[0] >= FAILURE_WINDOW:
        failures.popleft()
    if len(failures) >= FAILURE_LIMIT:
        raise HTTPException(429, "尝试过于频繁，请稍后重试")


@router.post("/send", status_code=204)
async def send(transfer: CodeDelivery) -> None:
    check_limit()
    delivery = receivers.pop(transfer.code, None)
    if delivery is None or monotonic() >= delivery.expires:
        failures.append(monotonic())
        raise HTTPException(404, "接收码无效或已过期")
    delivery.emit("config", transfer.config)


@dataclass
class Receiver:
    events: asyncio.Queue[dict[str, str]] = field(
        default_factory=lambda: asyncio.Queue(EVENT_QUEUE_SIZE)
    )
    name: str = ""
    token: str = ""
    code: str = ""
    expires: float = 0

    def emit(self, event: str, data: str) -> None:
        if self.events.full():
            raise HTTPException(429, "大屏繁忙，请稍后重试")
        self.events.put_nowait({"event": event, "data": data})


receivers: dict[str, Receiver] = {}
screens: dict[str, Receiver] = {}


class Temporary(BaseModel, extra="forbid"):
    mode: Literal["temporary"]


class Trusted(BaseModel, extra="forbid"):
    mode: Literal["trusted"]
    secret: Key
    name: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=NAME_MAX_LENGTH
        ),
    ]


first_frame = TypeAdapter(Annotated[Temporary | Trusted, Field(discriminator="mode")])


class Pairing(BaseModel):
    code: Code


class ScreenTransfer(BaseModel):
    token: Key
    config: ConfigText


async def _read_registration(socket: WebSocket) -> Temporary | Trusted | None:
    try:
        frame = await asyncio.wait_for(socket.receive(), FIRST_FRAME_TIMEOUT)
        if frame["type"] == "websocket.disconnect":
            return None
        return first_frame.validate_json(frame.get("text") or "")
    except (TimeoutError, ValidationError) as error:
        reason = (
            "配置接收首帧超时"
            if isinstance(error, TimeoutError)
            else "配置接收首帧无效"
        )
        log.warning("%s，连接已拒绝", reason)
        await socket.close(status.WS_1008_POLICY_VIOLATION, reason)
        return None


@contextmanager
def _register_receiver(
    request: Temporary | Trusted,
) -> Generator[tuple[Receiver, dict[str, str]]]:
    """在连接存续期间注册接收端，退出时清理本次注册。"""
    screen = Receiver()
    if isinstance(request, Temporary):
        registry = receivers
        while (key := f"{secrets.randbelow(CODE_SPACE):06d}") in receivers:
            pass
        screen.expires = monotonic() + LIFETIME
        event = "code"
    else:
        registry = screens
        # A public ID or sender token must not allow screen impersonation.
        secret = bytes.fromhex(request.secret)
        key = hashlib.sha256(secret).hexdigest()
        screen.token = hmac.digest(secret, b"ashboard:send", "sha256").hex()
        screen.name = request.name
        event = "registered"

    registry[key] = screen
    try:
        yield screen, {"event": event, "data": key}
    finally:
        if registry.get(key) is screen:
            del registry[key]


async def _relay(socket: WebSocket, screen: Receiver, *, temporary: bool) -> None:
    async with asyncio.TaskGroup() as tasks:
        # A quiet screen still needs to notice a disconnect immediately.
        incoming = tasks.create_task(socket.receive())
        while True:
            outgoing = tasks.create_task(screen.events.get())
            done, _ = await asyncio.wait(
                (incoming, outgoing),
                timeout=screen.expires - monotonic() if temporary else None,
                return_when=asyncio.FIRST_COMPLETED,
            )
            if incoming in done:
                outgoing.cancel()
                if incoming.result()["type"] != "websocket.disconnect":
                    await socket.close(status.WS_1008_POLICY_VIOLATION, "请勿重复注册")
                break
            if outgoing in done:
                await socket.send_json(outgoing.result())
            else:
                outgoing.cancel()
                await socket.send_json({"event": "expired"})
            if temporary:
                incoming.cancel()
                await socket.close()
                break


@router.websocket("/ws")
async def receive_config(socket: WebSocket) -> None:
    await socket.accept()
    if (request := await _read_registration(socket)) is None:
        return
    with _register_receiver(request) as (screen, greeting):
        try:
            await socket.send_json(greeting)
            await _relay(socket, screen, temporary=isinstance(request, Temporary))
        except* WebSocketDisconnect:
            pass


@router.get("/screens")
async def online() -> dict[str, str]:
    return {key: screen.name for key, screen in screens.items()}


def lookup(key: str) -> Receiver:
    if key not in screens:
        raise HTTPException(404, "大屏已离线")
    return screens[key]


@router.post("/screens/{key}/request", status_code=204)
async def request_pairing(key: str) -> None:
    screen = lookup(key)
    now = monotonic()
    if now < screen.expires:
        if screen.code:
            return
        raise HTTPException(429, "配对请求过于频繁，请稍后重试")
    code = f"{secrets.randbelow(CODE_SPACE):06d}"
    screen.emit("pairing", code)
    screen.code = code
    screen.expires = now + LIFETIME


@router.post("/screens/{key}/pair")
async def pair(key: str, body: Pairing) -> str:
    check_limit()
    screen = lookup(key)
    if monotonic() >= screen.expires or body.code != screen.code:
        failures.append(monotonic())
        raise HTTPException(403, "配对码无效或已过期")
    screen.emit("paired", screen.name)
    screen.code = ""
    screen.expires = monotonic() + PAIRING_COOLDOWN
    return screen.token


@router.post("/screens/{key}/send", status_code=204)
async def send_to_screen(key: str, body: ScreenTransfer) -> None:
    screen = lookup(key)
    if not secrets.compare_digest(screen.token, body.token):
        raise HTTPException(403, "请重新配对")
    screen.emit("config", body.config)
