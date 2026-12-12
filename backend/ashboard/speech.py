import asyncio
import os

import aiohttp
import edge_tts
from async_lru import alru_cache
from edge_tts.exceptions import EdgeTTSException
from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

router = APIRouter()


class SpeechRequest(BaseModel):
    text: str = Field(min_length=1, max_length=200, pattern=r"\S")


async def minimax_audio(text: str, api_key: str) -> bytes:
    async with aiohttp.ClientSession(raise_for_status=True) as client:
        async with client.post(
            "https://api.minimax.cn/v1/t2a_v2",
            headers={"Authorization": f"Bearer {api_key}"},
            json={
                "model": "speech-2.8-turbo",
                "text": text,
                "stream": False,
                "voice_setting": {"voice_id": "male-qn-badao"},
                "audio_setting": {"format": "mp3"},
            },
        ) as response:
            result = await response.json()
    match result:
        case {"base_resp": {"status_code": 0}, "data": {"audio": str(audio)}}:
            return bytes.fromhex(audio)
        case _:
            raise ValueError("MiniMax synthesis failed")


async def edge_audio(text: str) -> bytes:
    audio = bytearray()
    async for chunk in edge_tts.Communicate(text, "zh-CN-YunjianNeural").stream():
        if chunk["type"] == "audio":
            audio.extend(chunk["data"])
    return bytes(audio)


@alru_cache(maxsize=128)
async def synthesize(text: str, api_key: str) -> bytes:
    try:
        async with asyncio.timeout(15):
            audio = (
                await minimax_audio(text, api_key)
                if api_key
                else await edge_audio(text)
            )
    except (aiohttp.ClientError, EdgeTTSException, TimeoutError, ValueError) as error:
        raise HTTPException(status_code=502, detail="语音合成服务不可用") from error
    if not audio:
        raise HTTPException(status_code=502, detail="未收到语音数据")
    return audio


@router.post("/api/speech")
async def speech(request: SpeechRequest) -> Response:
    api_key = os.environ.get("MINIMAX_API_KEY", "").strip()
    audio = await synthesize(request.text, api_key)
    return Response(content=audio, media_type="audio/mpeg")
