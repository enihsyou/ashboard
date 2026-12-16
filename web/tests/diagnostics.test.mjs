import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchApi, getDiagnostics, openApiStream, resetLifetime } from '../src/diagnostics.ts'
import { readPrevious, savePrevious, clearMarketCache } from '../src/market-cache.ts'

test('counts requests, SSE reconnections and incoming events independently', async t => {
  resetLifetime()
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  const EventSource = globalThis.EventSource
  globalThis.EventSource = class extends EventTarget {}
  t.after(() => { globalThis.EventSource = EventSource })

  await fetchApi('/api/intraday/sh600000?date=2026-12-10')
  await fetchApi('/api/intraday/sz000001?date=2026-12-11')
  await fetchApi('/api/speech', { method: 'POST' })
  const quotes = openApiStream('/api/stock-quotes/events?symbols=sh600000', 'message')
  const market = openApiStream('/api/events', 'snapshot', 'update')
  quotes.dispatchEvent(new Event('open'))
  quotes.dispatchEvent(new Event('error'))
  quotes.dispatchEvent(new Event('open'))
  quotes.dispatchEvent(new MessageEvent('message', { data: '[{},{}]' }))
  market.dispatchEvent(new MessageEvent('snapshot'))
  market.dispatchEvent(new MessageEvent('update'))
  market.dispatchEvent(new MessageEvent('update'))
  assert.equal(getDiagnostics().page.requests['GET /api/intraday/{symbol}'], 2)
  assert.equal(getDiagnostics().page.requests['POST /api/speech'], 1)
  assert.equal(getDiagnostics().page.requests['GET /api/stock-quotes/events'], 2)
  assert.equal(getDiagnostics().page.requests['GET /api/events'], 1)
  assert.deepEqual(getDiagnostics().page.streamEvents, {
    'GET /api/stock-quotes/events · message': 1,
    'GET /api/events · snapshot': 1,
    'GET /api/events · update': 2,
  })

  market.dispatchEvent(new Event('error'))
  market.dispatchEvent(new Event('open'))
  market.dispatchEvent(new MessageEvent('snapshot'))
  const before = getDiagnostics().page
  assert.equal(before.requests['GET /api/events'], 2)
  assert.equal(before.streamEvents['GET /api/events · update'], 2)
  assert.deepEqual(getDiagnostics().lifetime, before)
  resetLifetime()
  assert.equal(getDiagnostics().page, before)
  assert.deepEqual(getDiagnostics().lifetime.streamEvents, {})
  market.dispatchEvent(new MessageEvent('update'))
  assert.equal(getDiagnostics().page.streamEvents['GET /api/events · update'], 3)
  assert.equal(getDiagnostics().lifetime.streamEvents['GET /api/events · update'], 1)
  assert.deepEqual(getDiagnostics().lifetime.requests, {})
})

function mockStorage(t) {
  const entries = new Map()
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => entries.get(key),
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  } })
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage)
    else delete globalThis.localStorage
  })
  return entries
}

test('a new page restores lifetime pushes, including resets, separately from the current page', async t => {
  mockStorage(t)
  const original = globalThis.EventSource
  globalThis.EventSource = class extends EventTarget {}
  t.after(() => { globalThis.EventSource = original })
  const first = await import('../src/diagnostics.ts?first')
  const market = first.openApiStream('/api/events', 'update')
  market.dispatchEvent(new MessageEvent('update'))
  market.dispatchEvent(new MessageEvent('update'))
  first.recordCacheLookup('snapshot', true)
  first.recordCacheLookup('snapshot', false)
  clearMarketCache()
  const second = await import('../src/diagnostics.ts?second')
  assert.deepEqual(second.getDiagnostics().page.caches.snapshot, { lookups: 0, hits: 0 })
  assert.deepEqual(second.getDiagnostics().lifetime.caches.snapshot, { lookups: 2, hits: 1 })
  assert.deepEqual(second.getDiagnostics().page.streamEvents, {})
  assert.equal(second.getDiagnostics().lifetime.streamEvents['GET /api/events · update'], 2)
  second.openApiStream('/api/events', 'update').dispatchEvent(new MessageEvent('update'))
  assert.equal(second.getDiagnostics().lifetime.streamEvents['GET /api/events · update'], 3)
  second.resetLifetime()
  assert.equal(second.getDiagnostics().page.streamEvents['GET /api/events · update'], 1)
  const third = await import('../src/diagnostics.ts?third')
  assert.deepEqual(third.getDiagnostics().lifetime.streamEvents, {})
  market.dispatchEvent(new MessageEvent('update'))
  assert.equal(first.getDiagnostics().lifetime.streamEvents['GET /api/events · update'], 1)
  assert.equal(first.getDiagnostics().page.streamEvents['GET /api/events · update'], 3)
})

test('clearing lifetime preserves current cache reads and occupied bytes', t => {
  const entries = mockStorage(t)
  resetLifetime()
  const date = '2026-12-11'
  t.mock.method(Date, 'now', () => Date.parse(date + 'T14:30:00+08:00'))
  savePrevious(date, [{ time: '09:30', previous: 500 }])
  assert.equal(readPrevious('2026-12-12'), undefined)
  assert.equal(readPrevious(date).date, date)
  const bytes = Buffer.byteLength(entries.get('ashboard:previous:v1'))
  assert.deepEqual(getDiagnostics().page.caches.previousTurnover, { lookups: 2, hits: 1 })

  resetLifetime()
  assert.deepEqual(getDiagnostics().lifetime.caches.previousTurnover, { lookups: 0, hits: 0 })
  assert.equal(getDiagnostics().bytes.previousTurnover, bytes)
  assert.deepEqual(getDiagnostics().page.caches.previousTurnover, { lookups: 2, hits: 1 })
  assert.equal(readPrevious(date).date, date)
  clearMarketCache()
  assert.equal(getDiagnostics().bytes.previousTurnover, 0)
})

test('groups screen requests by action across devices', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response())
  for (const path of ['tv/request', 'tv/pair', 'tv/send', 'office/send']) {
    await fetchApi('/api/config/screens/' + path, { method: 'POST' })
  }
  const { requests } = getDiagnostics().page
  assert.equal(requests['POST /api/config/screens/{key}/request'], 1)
  assert.equal(requests['POST /api/config/screens/{key}/pair'], 1)
  assert.equal(requests['POST /api/config/screens/{key}/send'], 2)
})
