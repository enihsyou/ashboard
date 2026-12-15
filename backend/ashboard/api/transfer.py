"""Manual configuration transfers between pages on this instance."""

import asyncio
import hashlib
import hmac
import secrets
from collections import deque
from collections.abc import AsyncGenerator
from dataclasses import dataclass, field
from time import monotonic
from typing import Annotated

from fastapi import APIRouter, HTTPException
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/config")
receivers: dict[str, asyncio.Future[str]] = {}
failures: deque[float] = deque()
LIFETIME = 120


Code = Annotated[str, Field(pattern=r"^[0-9]{6}$")]
ConfigText = Annotated[str, Field(min_length=1, max_length=262144)]
Key = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


class Transfer(BaseModel):
    code: Code
    config: ConfigText


@router.get("/receive", response_class=EventSourceResponse)
async def receive() -> AsyncGenerator[ServerSentEvent, None]:
    while (code := f"{secrets.randbelow(1000000):06d}") in receivers:
        pass
    delivery = asyncio.get_running_loop().create_future()
    receivers[code] = delivery
    try:
        yield ServerSentEvent(event="code", raw_data=code)
        try:
            config = await asyncio.wait_for(delivery, LIFETIME)
        except TimeoutError:
            yield ServerSentEvent(event="expired", raw_data="expired")
        else:
            yield ServerSentEvent(event="config", data=config)
    finally:
        del receivers[code]


def check_limit() -> None:
    # A guess targets every open code, so limit misses across the whole instance.
    now = monotonic()
    while failures and now - failures[0] >= 60:
        failures.popleft()
    if len(failures) >= 10:
        raise HTTPException(429, "尝试过于频繁，请稍后重试")


@router.post("/send", status_code=204)
async def send(transfer: Transfer) -> None:
    check_limit()
    delivery = receivers.get(transfer.code)
    if delivery is None or delivery.done():
        failures.append(monotonic())
        raise HTTPException(404, "接收码无效或已过期")
    delivery.set_result(transfer.config)


@dataclass
class Screen:
    events: asyncio.Queue[ServerSentEvent] = field(
        default_factory=lambda: asyncio.Queue(8)
    )
    key: str = ""
    name: str = ""
    token: str = ""
    code: str = ""
    expires: float = 0

    def emit(self, event: str, data: str) -> None:
        if self.events.full():
            raise HTTPException(429, "大屏繁忙，请稍后重试")
        self.events.put_nowait(ServerSentEvent(event=event, data=data))


pending: dict[str, Screen] = {}
screens: dict[str, Screen] = {}


class Registration(BaseModel):
    challenge: Key
    secret: Key
    name: str = Field(min_length=1, max_length=32)


class Pairing(BaseModel):
    code: Code


class ScreenTransfer(BaseModel):
    token: Key
    config: ConfigText


@router.get("/screens/events", response_class=EventSourceResponse)
async def screen_events() -> AsyncGenerator[ServerSentEvent, None]:
    # EventSource cannot send a POST body. Bind this stream once without putting
    # the persistent screen secret in the URL or access log.
    challenge = secrets.token_hex(32)
    screen = Screen()
    pending[challenge] = screen
    try:
        yield ServerSentEvent(event="challenge", raw_data=challenge)
        while True:
            yield await screen.events.get()
    finally:
        pending.pop(challenge, None)
        if screens.get(screen.key) is screen:
            del screens[screen.key]


@router.post("/screens/register")
async def register(body: Registration) -> str:
    screen = pending.pop(body.challenge, None)
    if screen is None:
        raise HTTPException(404, "接收连接已断开")
    # Knowing a public screen ID or a sender token must not allow impersonation.
    secret = bytes.fromhex(body.secret)
    key = hashlib.sha256(secret).hexdigest()
    screen.token = hmac.digest(secret, b"ashboard:send", "sha256").hex()
    screen.key = key
    screen.name = body.name
    screens[key] = screen
    return key


@router.get("/screens")
async def online() -> dict[str, str]:
    return {key: screen.name for key, screen in screens.items()}


def lookup(key: str) -> Screen:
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
    code = f"{secrets.randbelow(1000000):06d}"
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
    screen.expires = monotonic() + 10
    return screen.token


@router.post("/screens/{key}/send", status_code=204)
async def send_to_screen(key: str, body: ScreenTransfer) -> None:
    screen = lookup(key)
    if not secrets.compare_digest(screen.token, body.token):
        raise HTTPException(403, "请重新配对")
    screen.emit("config", body.config)
