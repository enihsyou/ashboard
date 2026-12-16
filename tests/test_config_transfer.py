import unittest
from unittest.mock import patch

from fastapi import HTTPException

from ashboard.api import transfer


class ConfigTransferTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.addCleanup(transfer.failures.clear)

    async def receiver(self):
        stream = transfer.events("temporary")
        self.addAsyncCleanup(stream.aclose)
        code = (await anext(stream)).raw_data
        assert code is not None
        self.assertRegex(code, r"^[0-9]{6}$")
        return stream, transfer.Transfer(
            code=code, config='{"version":1,"layout":"tv"}'
        )

    async def test_target_and_single_use(self):
        first, a = await self.receiver()
        second, b = await self.receiver()
        self.assertNotEqual(a.code, b.code)
        b.config = '{"version":1,"watchlist":[]}'
        await transfer.send(b)
        with self.assertRaises(HTTPException) as error:
            await transfer.send(b)
        self.assertEqual(error.exception.status_code, 404)
        await transfer.send(a)
        self.assertEqual((await anext(first)).data, a.config)
        self.assertEqual((await anext(second)).data, b.config)

    async def test_close_or_expire(self):
        first, a = await self.receiver()
        await first.aclose()
        with self.assertRaises(HTTPException):
            await transfer.send(a)
        with patch.object(transfer, "LIFETIME", 0):
            second, b = await self.receiver()
            self.assertEqual((await anext(second)).event, "expired")
        with self.assertRaises(HTTPException):
            await transfer.send(b)

    async def test_limit_incorrect_guesses(self):
        message = transfer.Transfer(code="000000", config="{}")
        for _ in range(10):
            with self.assertRaises(HTTPException) as error:
                await transfer.send(message)
            self.assertEqual(error.exception.status_code, 404)
        with self.assertRaises(HTTPException) as error:
            await transfer.send(message)
        self.assertEqual(error.exception.status_code, 429)

    async def screen(self, secret="a" * 64):
        stream = transfer.events("trusted")
        self.addAsyncCleanup(stream.aclose)
        challenge = (await anext(stream)).raw_data
        assert challenge
        registration = transfer.Registration(
            challenge=challenge, secret=secret, name="客厅电视"
        )
        key = await transfer.register(registration)
        with self.assertRaises(HTTPException):
            await transfer.register(registration)
        return stream, key

    async def test_screen_pairing_and_reconnect(self):
        stream, key = await self.screen()
        self.assertEqual(await transfer.online(), {key: "客厅电视"})
        await transfer.request_pairing(key)
        code = (await anext(stream)).data
        pairing = transfer.Pairing(code=code)
        token = await transfer.pair(key, pairing)
        self.assertEqual((await anext(stream)).event, "paired")
        with self.assertRaises(HTTPException):
            await transfer.pair(key, pairing)
        await stream.aclose()
        self.assertEqual(await transfer.online(), {})
        message = transfer.ScreenTransfer(
            token=token, config='{"version":1,"rules":[]}'
        )
        with self.assertRaises(HTTPException):
            await transfer.send_to_screen(key, message)
        new_stream, new_key = await self.screen()
        self.assertEqual(new_key, key)
        await transfer.send_to_screen(new_key, message)
        self.assertEqual((await anext(new_stream)).data, message.config)
        await new_stream.aclose()
        _, rotated = await self.screen("b" * 64)
        with self.assertRaises(HTTPException) as rejected:
            await transfer.send_to_screen(rotated, message)
        self.assertEqual(rejected.exception.status_code, 403)

    async def test_expired_screen_code(self):
        stream, key = await self.screen()
        with patch.object(transfer, "LIFETIME", 0):
            await transfer.request_pairing(key)
        with self.assertRaises(HTTPException):
            await transfer.pair(key, transfer.Pairing(code=(await anext(stream)).data))
