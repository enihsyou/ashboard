import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { watchDistribution } from '../src/market/watch-distribution.ts'

test('distribution refreshes every minute without overlapping and stops on close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  t.mock.method(globalThis, 'fetch', (url, { signal }) =>
    new Promise(resolve => calls.push({ url, signal, resolve })))
  const results = []
  const close = watchDistribution(true, result => results.push(result))
  assert.equal(calls[0].url, '/api/breadth/distribution')
  t.mock.timers.tick(60_000)
  assert.equal(calls.length, 1)
  calls[0].resolve(Response.json({ bins: [1] }))
  await setImmediate()
  t.mock.timers.tick(59_999)
  assert.equal(calls.length, 1)
  t.mock.timers.tick(1)
  assert.equal(calls.length, 2)
  close()
  assert.ok(calls[1].signal.aborted)
  calls[1].resolve(Response.json({ bins: [2] }))
  await setImmediate()
  t.mock.timers.tick(120_000)
  assert.equal(calls.length, 2)
  assert.deepEqual(results, [{ bins: [1] }])
})

test('a closed market loads only once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ bins: [] }))
  const close = watchDistribution(false, () => {})
  await setImmediate()
  t.mock.timers.tick(120_000)
  assert.equal(fetch.mock.callCount(), 1)
  close()
})
