import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchApi, getDiagnostics, openApiStream, resetDiagnostics } from '../src/diagnostics.ts'
import { readPrevious, savePrevious, clearMarketCache } from '../src/market-cache.ts'

test('counts requests, SSE reconnections and incoming events independently', async t => {
  resetDiagnostics()
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  const EventSource = globalThis.EventSource
  globalThis.EventSource = class extends EventTarget {}
  t.after(() => { globalThis.EventSource = EventSource })

  await fetchApi('/api/anomalies/2026-12-10/sh600000/chart')
  await fetchApi('/api/anomalies/2026-12-11/sz000001/chart?unused=1')
  await fetchApi('/api/speech', { method: 'POST' })
  const quotes = openApiStream('/api/alert-quotes?symbols=sh600000', 'message')
  const market = openApiStream('/api/events', 'snapshot', 'update')
  quotes.dispatchEvent(new Event('open'))
  quotes.dispatchEvent(new Event('error'))
  quotes.dispatchEvent(new Event('open'))
  quotes.dispatchEvent(new MessageEvent('message', { data: '[{},{}]' }))
  market.dispatchEvent(new MessageEvent('snapshot'))
  market.dispatchEvent(new MessageEvent('update'))
  market.dispatchEvent(new MessageEvent('update'))
  assert.equal(getDiagnostics().requests['GET /api/anomalies/{trade_date}/{symbol}/chart'], 2)
  assert.equal(getDiagnostics().requests['POST /api/speech'], 1)
  assert.equal(getDiagnostics().requests['GET /api/alert-quotes'], 2)
  assert.equal(getDiagnostics().requests['GET /api/events'], 1)
  assert.deepEqual(getDiagnostics().streamEvents, {
    'GET /api/alert-quotes · message': 1,
    'GET /api/events · snapshot': 1,
    'GET /api/events · update': 2,
  })

  resetDiagnostics()
  assert.deepEqual(getDiagnostics().streamEvents, {})
  market.dispatchEvent(new MessageEvent('update'))
  assert.equal(getDiagnostics().streamEvents['GET /api/events · update'], 1)
  assert.equal(getDiagnostics().requests['GET /api/events'], 0)
})

test('clears counts while retaining the occupied bytes of existing market data', t => {
  resetDiagnostics()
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
  const date = '2026-12-11'
  t.mock.method(Date, 'now', () => Date.parse(date + 'T14:30:00+08:00'))
  savePrevious(date, [{ time: '09:30', previous: 500 }])
  assert.equal(readPrevious('2026-12-12'), undefined)
  assert.equal(readPrevious(date).date, date)
  const bytes = Buffer.byteLength(entries.get('ashboard:previous:v1'))
  assert.deepEqual(getDiagnostics().caches.previousTurnover, { lookups: 2, hits: 1, bytes })

  resetDiagnostics()
  assert.deepEqual(getDiagnostics().caches.previousTurnover, { lookups: 0, hits: 0, bytes })
  assert.equal(getDiagnostics().requests['POST /api/speech'], 0)
  assert.equal(readPrevious(date).date, date)
  clearMarketCache()
  assert.equal(getDiagnostics().caches.previousTurnover.bytes, 0)
})
