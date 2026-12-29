import assert from 'node:assert/strict'
import test from 'node:test'
import { marketMeta } from '../src/market/market-meta.ts'
import { marketSession } from '../src/market/market-session.ts'
import { subscribeMarket } from '../src/market/market-stream.ts'

function connect(t) {
  const original = globalThis.EventSource
  let stream
  globalThis.EventSource = class extends EventTarget {
    constructor() {
      super()
      stream = this
    }
    close() {
      this.closed = true
    }
  }
  t.after(() => {
    globalThis.EventSource = original
  })
  const snapshots = [],
    updates = [],
    alerts = [],
    states = []
  const close = subscribeMarket(
    data => snapshots.push(data),
    data => updates.push(data),
    data => alerts.push(data),
    state => states.push(state),
  )
  const send = (type, data) => stream.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }))
  return { stream, snapshots, updates, alerts, states, close, send }
}

test('SSE provides the initial summary and reconnects without a second HTTP request', t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  const { stream, snapshots, updates, alerts, states, close, send } = connect(t)
  send('snapshot', { generated_at: 'a' })
  send('update', { phase: 'open' })
  send('alerts', [{ symbol: 'sh600000' }])
  assert.deepEqual(alerts, [[{ symbol: 'sh600000' }]])
  const wave = { label: '炸板潮', count: 10, at: '2026-12-14T10:00:00+08:00' }
  send('wave', wave)
  assert.deepEqual(alerts.at(-1), wave)
  send('error')
  send('snapshot', { generated_at: 'b' })
  close()
  assert.equal(stream.closed, true)
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(snapshots, [{ generated_at: 'a' }, { generated_at: 'b' }])
  assert.deepEqual(updates, [{ phase: 'open' }])
  assert.deepEqual(states, ['connected', 'reconnecting', 'connected'])
})

test('initial failures wait for the reconnect snapshot', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ generated_at: 'a' }))
  const { snapshots, close, send } = connect(t)
  send('error')
  send('error')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(snapshots, [])
  send('snapshot', { generated_at: 'a' })
  assert.equal(snapshots.length, 1)
  assert.equal(fetch.mock.callCount(), 0)
  close()
})

test('server time advances across device clock jumps and stale snapshots until the next clock event', async t => {
  const { marketNow, clockSample } = await import('../src/market/market-time.ts')
  const { send, close } = connect(t)
  let elapsed = 0
  const server = Date.parse('2026-12-14T09:34:03+08:00')
  t.mock.method(performance, 'now', () => elapsed)
  t.mock.method(Date, 'now', () => server - 5000)
  send('clock', server)
  send('snapshot', { generated_at: '2026-12-11T15:00:00+08:00' })
  assert.equal(clockSample().deviceOffset, -5000)
  Date.now.mock.mockImplementation(() => server + 3600000)
  elapsed += 2300
  assert.equal(marketNow(), server + 2300)
  send('error')
  send('clock', server + 60_000)
  assert.equal(marketNow(), server + 60_000)
  close()
})

test('SSE 跨日更新休市安排，A 股节假日不倒计时', t => {
  const { send, close } = connect(t)
  const original = marketMeta.changes
  t.after(() => {
    marketMeta.changes = original
    close()
  })
  const beforeOpen = new Date('2026-10-01T09:29:30+08:00')
  send('calendar', { CN: { day: '2026-10-01', sessions: [], holiday: '国庆节' } })
  assert.equal(marketSession(beforeOpen).phase, 'closed')
  assert.equal(marketSession(beforeOpen).warning, undefined)
  send('calendar', {})
  assert.equal(marketSession(beforeOpen).warning?.remaining, 30)
})
