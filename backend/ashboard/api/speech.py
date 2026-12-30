import asyncio
import json
import logging
from collections import OrderedDict
from collections.abc import AsyncIterator
from hashlib import sha256
from pathlib import Path

import aiohttp
from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from starlette.config import Config

from ashboard.cache import CACHE_DIR
from ashboard.cache_utils import atomic_write
from ashboard.metrics import cache_lookup, upstream, upstream_op

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api")
MODEL = "speech-2.8-turbo"
MINIMAX_VOICE = "male-qn-jingying"
CACHE_SIZE = 8192
SPEECH_TIMEOUT = 15
SPEECH_MAX_LENGTH = 20
STREAM_BUFFER_BYTES = 1024 * 1024
config = Config(".env" if Path(".env").is_file() else None)
speech_dir = CACHE_DIR / "speech"


class SpeechRequest(BaseModel):
    text: str = Field(min_length=1, max_length=SPEECH_MAX_LENGTH, pattern=r"\S")


class Voice(BaseModel):
    model_config = ConfigDict(frozen=True)
    api_key: SecretStr

    def description(self) -> str:
        return f"MiniMax CN / {MODEL} / {MINIMAX_VOICE}"


def configured_voice() -> Voice | None:
    key = config("MINIMAX_API_KEY", default="").strip()
    return Voice(api_key=SecretStr(key)) if key else None


async def minimax_audio(text: str, voice: Voice) -> AsyncIterator[bytes]:
    """逐块读取合成音频，跳过结束帧中的重复音频，流未正常结束时抛错。"""
    async with aiohttp.ClientSession(
        raise_for_status=True, read_bufsize=STREAM_BUFFER_BYTES
    ) as client:
        async with client.post(
            "https://api.minimax.cn/v1/t2a_v2",
            headers={"Authorization": f"Bearer {voice.api_key.get_secret_value()}"},
            json={
                "model": MODEL,
                "text": text,
                "stream": True,
                "stream_options": {"exclude_aggregated_audio": True},
                "voice_setting": {"voice_id": MINIMAX_VOICE, "pitch": 0},
                "text_normalization_mode": "basic",
                "audio_setting": {"format": "mp3"},
            },
        ) as response:
            async for line in response.content:
                if not line.startswith(b"data:"):
                    continue
                packet = json.loads(line[5:])
                if packet.get("base_resp", {}).get("status_code", 0) != 0:
                    raise ValueError("MiniMax synthesis failed")
                data = packet.get("data") or {}
                # Status 2 marks completion, never append a second copy of the MP3.
                if data.get("status") == 2:
                    return
                if data.get("audio"):
                    yield bytes.fromhex(data["audio"])
            raise ValueError("Incomplete MiniMax stream")


class Synthesis:
    """Each listener starts at chunk zero, including listeners joining mid-stream."""

    def __init__(self, key: tuple[Voice, str]):
        self.chunks: list[bytes] = []
        self.changed = asyncio.Event()
        self.failed = False
        self.task = asyncio.create_task(self.produce(key))

    async def produce(self, key: tuple[Voice, str]) -> None:
        voice, text = key
        digest = sha256(f"{voice.description()}\0{text}".encode()).hexdigest()
        path = speech_dir / f"{digest}.mp3"
        try:
            try:
                audio = await asyncio.to_thread(path.read_bytes)
            except FileNotFoundError:
                audio = None
            except OSError as error:
                log.warning("Cannot read speech cache %s: %s", path, error)
                audio = None
            if audio:
                cache_lookup("speech", "disk")
                self.chunks.append(audio)
                remember(key, audio)
                return
            cache_lookup("speech", "load")
            with upstream_op("speech"), upstream("minimax"):
                async with asyncio.timeout(SPEECH_TIMEOUT):
                    async for chunk in minimax_audio(text, voice):
                        if chunk:
                            self.chunks.append(chunk)
                            self.changed.set()
                if not self.chunks:
                    raise ValueError("Empty speech stream")
            audio = b"".join(self.chunks)
            remember(key, audio)
            try:
                await asyncio.to_thread(atomic_write, path, audio)
            except OSError as error:
                log.warning("Cannot write speech cache %s: %s", path, error)
        except (
            aiohttp.ClientError,
            TimeoutError,
            ValueError,
        ) as error:
            log.warning("MiniMax synthesis failed: %s", error)
            self.failed = True
        finally:
            pending.pop(key, None)
            self.changed.set()

    async def listen(self) -> AsyncIterator[bytes]:
        """从首块开始跟随共享合成任务，合成失败时中断传输以免缓存残缺音频。"""
        index = 0
        while True:
            while index < len(self.chunks):
                index += 1
                yield self.chunks[index - 1]
            if self.task.done():
                await self.task
                if self.failed:
                    # Headers are already sent. Break the transfer so a partial MP3
                    # cannot look like a successfully completed browser download.
                    raise OSError("语音合成中断")
                return
            self.changed.clear()
            await self.changed.wait()


cache: OrderedDict[tuple[Voice, str], bytes] = OrderedDict()
pending: dict[tuple[Voice, str], Synthesis] = {}


def remember(key: tuple[Voice, str], audio: bytes) -> None:
    cache[key] = audio
    if len(cache) > CACHE_SIZE:
        cache.popitem(last=False)


@router.post("/speech")
async def speech(request: SpeechRequest) -> Response:
    voice = configured_voice()
    if voice is None:
        raise HTTPException(status_code=502, detail="语音合成服务不可用")
    key = (voice, request.text)
    if key in cache:
        cache_lookup("speech", "memory")
        cache.move_to_end(key)
        return Response(content=cache[key], media_type="audio/mpeg")
    if key not in pending:
        pending[key] = Synthesis(key)
    else:
        cache_lookup("speech", "wait")
    synthesis = pending[key]
    # Keep HTTP 502 available until the first playable data arrives.
    if not synthesis.chunks:
        await synthesis.changed.wait()
        if not synthesis.chunks:
            await synthesis.task
            raise HTTPException(status_code=502, detail="语音合成服务不可用")
    if synthesis.task.done() and key in cache:
        return Response(content=cache[key], media_type="audio/mpeg")
    return StreamingResponse(
        synthesis.listen(),
        media_type="audio/mpeg",
        headers={"X-Accel-Buffering": "no", "X-Speech-Stream": "1"},
    )
