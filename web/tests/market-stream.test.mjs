import assert from 'node:assert/strict'
import test from 'node:test'
import { subscribeMarket } from '../src/market-stream.ts'

function connect(t) {
  const original = globalThis.EventSource
  let stream
  globalThis.EventSource = class extends EventTarget {
    constructor() { super(); stream = this }
    close() { this.closed = true }
  }
  t.after(() => { globalThis.EventSource = original })
  const snapshots = [], updates = [], states = []
  const close = subscribeMarket(data => snapshots.push(data), data => updates.push(data), state => states.push(state))
  const send = (type, data) => stream.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }))
  return { stream, snapshots, updates, states, close, send }
}

test('SSE provides the initial summary and reconnects without a second HTTP request', t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  const { stream, snapshots, updates, states, close, send } = connect(t)
  send('snapshot', { generated_at: 'a' })
  send('update', { phase: 'open' })
  send('error')
  send('snapshot', { generated_at: 'b' })
  close()
  assert.equal(stream.closed, true)
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(snapshots, [{ generated_at: 'a' }, { generated_at: 'b' }])
  assert.deepEqual(updates, [{ phase: 'open' }])
  assert.deepEqual(states, ['connected', 'reconnecting', 'connected'])
})

test('an initial stream failure loads one summary and skips its duplicate on recovery', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ generated_at: 'a' }))
  const { snapshots, close, send } = connect(t)
  send('error')
  send('error')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(snapshots, [{ generated_at: 'a' }])
  send('snapshot', { generated_at: 'a' })
  assert.equal(snapshots.length, 1)
  assert.equal(fetch.mock.callCount(), 1)
  close()
})
