import asyncio
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi import HTTPException, Response
from fastapi.responses import StreamingResponse
from pydantic import ValidationError

from ashboard.api.speech import SpeechRequest, cache, configured_voice, speech
from tests.metric_samples import expect_lookups, expect_upstream


async def read_stream(response: Response) -> bytes:
    assert isinstance(response, StreamingResponse)
    chunks = []
    async for chunk in response.body_iterator:
        assert isinstance(chunk, bytes)
        chunks.append(chunk)
    return b"".join(chunks)


class SpeechTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {"MINIMAX_API_KEY": ""}))
        folder = self.enterContext(TemporaryDirectory())
        self.enterContext(patch("ashboard.api.speech.speech_dir", Path(folder)))
        cache.clear()
        self.addCleanup(cache.clear)

    @patch("ashboard.api.speech.minimax_audio")
    async def test_stream_starts_before_completion_and_late_listener_replays(
        self, synthesize
    ):
        os.environ["MINIMAX_API_KEY"] = "test-key"
        expect_lookups(self, "speech", memory=1, load=1, wait=1)
        complete = asyncio.Event()

        async def stream(text, voice):
            yield b"first"
            await complete.wait()
            yield b"second"

        synthesize.side_effect = stream
        request = SpeechRequest(text="异动")
        response = await asyncio.wait_for(speech(request), 1)
        assert isinstance(response, StreamingResponse)
        self.assertEqual(response.media_type, "audio/mpeg")
        self.assertEqual(response.headers["X-Speech-Stream"], "1")
        self.assertEqual(await anext(aiter(response.body_iterator)), b"first")
        self.assertFalse(cache)
        second = await speech(request)
        assert isinstance(second, StreamingResponse)
        self.assertEqual(await anext(aiter(second.body_iterator)), b"first")
        complete.set()
        self.assertEqual(await read_stream(response), b"second")
        self.assertEqual(await read_stream(second), b"second")
        self.assertEqual((await speech(request)).body, b"firstsecond")
        self.assertEqual(synthesize.call_args.args[0], "异动")

    @patch("ashboard.api.speech.minimax_audio")
    async def test_empty_audio_is_not_cached(self, synthesize):
        os.environ["MINIMAX_API_KEY"] = "test-key"

        async def stream(text, voice):
            if False:
                yield b""

        synthesize.side_effect = stream
        request = SpeechRequest(text="异动")
        with self.assertRaises(HTTPException) as raised:
            await speech(request)
        self.assertEqual(raised.exception.status_code, 502)
        self.assertFalse(cache)

    async def test_missing_api_key_is_unavailable(self):
        request = SpeechRequest(text="异动")
        with self.assertRaises(HTTPException) as raised:
            await speech(request)
        self.assertEqual(raised.exception.status_code, 502)
        self.assertFalse(cache)

    @patch("aiohttp.ClientSession.post")
    async def test_minimax_stream_settings_and_cache(self, post):
        os.environ["MINIMAX_API_KEY"] = "test-key"
        post.return_value.__aenter__.return_value.content.__aiter__.return_value = [
            b'data: {"data":{"status":1,"audio":"ff"},"base_resp":{"status_code":0}}\n',
            b"\n",
            b'data:{"data":{"status":1,"audio":"f364"}}\n',
            b'data: {"data":{"status":2,"audio":"fff364"}}\n',
        ]
        expect_upstream(self, "minimax", "speech", success=1)
        expect_lookups(self, "speech", memory=1, disk=1, load=1)
        request = SpeechRequest(text="上证指数快速拉升！")
        response = await speech(request)
        self.assertEqual(await read_stream(response), b"\xff\xf3d")
        self.assertEqual((await speech(request)).body, b"\xff\xf3d")
        post.assert_called_once()
        self.assertEqual(post.call_args.args, ("https://api.minimax.cn/v1/t2a_v2",))
        params = post.call_args.kwargs
        self.assertEqual(params["headers"]["Authorization"], "Bearer test-key")
        body = params["json"]
        self.assertTrue(body["stream"])
        self.assertTrue(body["stream_options"]["exclude_aggregated_audio"])
        self.assertEqual(body["text"], request.text)
        self.assertEqual(
            body["voice_setting"],
            {"voice_id": "male-qn-jingying", "pitch": 0},
        )
        cache.clear()
        os.environ["MINIMAX_API_KEY"] = "rotated-key"
        self.assertEqual((await speech(request)).body, b"\xff\xf3d")
        post.assert_called_once()
        os.environ["MINIMAX_API_KEY"] = "test-key"
        voice = configured_voice()
        assert voice is not None
        self.assertNotIn("test-key", voice.description())

    @patch("aiohttp.ClientSession.post")
    async def test_minimax_rejects_failed_and_truncated_audio(self, post):
        os.environ["MINIMAX_API_KEY"] = "test-key"
        expect_upstream(self, "minimax", "speech", error=2)
        lines = post.return_value.__aenter__.return_value.content.__aiter__
        lines.return_value = [b'data: {"base_resp":{"status_code":1004},"data":null}']
        request = SpeechRequest(text="行情")
        with self.assertRaises(HTTPException) as raised:
            await speech(request)
        self.assertEqual(raised.exception.status_code, 502)
        lines.return_value = [b'data: {"data":{"status":1,"audio":"aa"}}']
        with self.assertRaises(OSError):
            await read_stream(await speech(request))
        self.assertFalse(cache)

    def test_only_short_nonblank_text_is_accepted(self):
        self.assertEqual(SpeechRequest(text="股" * 20).text, "股" * 20)
        for text in ["", "  ", "股" * 21]:
            with self.assertRaises(ValidationError):
                SpeechRequest(text=text)
