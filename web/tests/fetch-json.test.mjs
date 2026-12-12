import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchJson } from '../src/fetch-json.ts'

test('a failed HTTP response rejects even when it contains valid JSON', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json([], { status: 503 }))
  await assert.rejects(fetchJson('/api/snapshot'), /503/)
})

test('cancellation during body decoding discards the result', async t => {
  const controller = new AbortController()
  const response = Response.json({ price: 10 })
  t.mock.method(globalThis, 'fetch', async () => response)
  t.mock.method(response, 'json', async () => {
    controller.abort()
    return { price: 10 }
  })
  await assert.rejects(fetchJson('/api/snapshot', controller.signal), { name: 'AbortError' })
})
