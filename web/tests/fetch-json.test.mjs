import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchJson } from '../src/fetch-json.ts'

test('a failed HTTP response rejects even when it contains valid JSON', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json([], { status: 503 }))
  await assert.rejects(fetchJson('/api/meta'), /503/)
})

test('cancellation while reading the body discards the result', async t => {
  const controller = new AbortController()
  const response = Response.json({ price: 10 })
  t.mock.method(globalThis, 'fetch', async () => response)
  const read = response.arrayBuffer.bind(response)
  t.mock.method(response, 'arrayBuffer', async () => {
    const buffer = await read()
    controller.abort()
    return buffer
  })
  await assert.rejects(fetchJson('/api/meta', controller.signal), { name: 'AbortError' })
})
