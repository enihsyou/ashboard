import os
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

from ashboard.speech import SpeechRequest, speech


class SpeechTests(unittest.IsolatedAsyncioTestCase):
    async def test_edge_assembles_only_audio_without_key(self):
        async def stream():
            yield {"type": "audio", "data": b"first"}
            yield {"type": "SentenceBoundary", "text": "异动"}
            yield {"type": "audio", "data": b"second"}

        with (
            patch.dict(os.environ, {"MINIMAX_API_KEY": ""}),
            patch("ashboard.speech.edge_tts.Communicate") as communicate,
        ):
            communicate.return_value.stream.side_effect = stream
            response = await speech(SpeechRequest(text="异动"))
        communicate.assert_called_once_with("异动", "zh-CN-YunjianNeural")
        self.assertEqual(response.media_type, "audio/mpeg")
        self.assertEqual(response.body, b"firstsecond")

    @patch.dict(os.environ, {"MINIMAX_API_KEY": "test-key"})
    @patch("aiohttp.ClientSession.post")
    async def test_minimax_uses_cn_endpoint_and_decodes_hex(self, post):
        post.return_value.__aenter__.return_value.json.return_value = {
            "base_resp": {"status_code": 0},
            "data": {"audio": "fff364"},
        }
        response = await speech(SpeechRequest(text="行情"))
        self.assertEqual(post.call_args.args, ("https://api.minimax.cn/v1/t2a_v2",))
        params = post.call_args.kwargs
        self.assertEqual(params["headers"]["Authorization"], "Bearer test-key")
        self.assertEqual(params["json"]["text"], "行情")
        self.assertEqual(params["json"]["voice_setting"]["voice_id"], "male-qn-badao")
        self.assertEqual(response.body, b"\xff\xf3d")

    @patch.dict(os.environ, {"MINIMAX_API_KEY": "test-key"})
    @patch("aiohttp.ClientSession.post")
    async def test_minimax_failure_is_reported_without_switching_provider(self, post):
        post.return_value.__aenter__.return_value.json.return_value = {
            "base_resp": {"status_code": 1004},
            "data": None,
        }
        with self.assertRaises(HTTPException) as raised:
            await speech(SpeechRequest(text="行情"))
        self.assertEqual(raised.exception.status_code, 502)

    def test_only_short_nonblank_text_is_accepted(self):
        for text in ["", "  ", "股" * 201]:
            with self.assertRaises(ValidationError):
                SpeechRequest(text=text)
