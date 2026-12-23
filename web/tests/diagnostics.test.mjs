import assert from 'node:assert/strict'
import test from 'node:test'
import { observePageActivity } from '../src/page-activity.ts'
import { fetchLine } from '../src/intraday.ts'
import { diagnosticReport } from '../src/diagnostic-report.ts'
import { fetchApi, flushLifetime, getDiagnostics, lifetimeFlushMs, openApiStream, recordCacheLookup, resetLifetime } from '../src/diagnostics.ts'
import {
  getPerformanceSample, measureWork, recordPageActivity, recordStreamTraffic, startPerformanceSample, startTiming, stopPerformanceSample,
} from '../src/performance-sample.ts'
import { readTurnover, saveTurnover, clearMarketCache } from '../src/market-cache.ts'

test('counts requests, SSE reconnections and incoming events independently', async t => {
  resetLifetime()
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  const EventSource = globalThis.EventSource
  globalThis.EventSource = class extends EventTarget {}
  t.after(() => { globalThis.EventSource = EventSource })

  await fetchApi('/api/series?date=2026-12-10&symbols=sh600000')
  await fetchApi('/api/series?date=2026-12-11&symbols=sz000001')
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
  assert.equal(getDiagnostics().page.requests['GET /api/series'], 2)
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
    get length() { return entries.size },
    key: index => [...entries.keys()][index] ?? null,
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
  first.flushLifetime()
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
  first.flushLifetime()
  assert.equal(first.getDiagnostics().lifetime.streamEvents['GET /api/events · update'], 1)
  assert.equal(first.getDiagnostics().page.streamEvents['GET /api/events · update'], 3)
})

test('SSE bursts accumulate in memory and flush on throttle, pagehide, hidden visibilitychange and cross-tab sync', async t => {
  const entries = mockStorage(t)
  let reads = 0
  let writes = 0
  const baseStorage = globalThis.localStorage
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem(key) { reads++; return baseStorage.getItem(key) },
    setItem(key, value) { writes++; baseStorage.setItem(key, value) },
    removeItem(key) { baseStorage.removeItem(key) },
  } })
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  const originalEventSource = globalThis.EventSource
  const win = new EventTarget()
  const doc = new EventTarget()
  doc.visibilityState = 'visible'
  doc.hidden = false
  globalThis.window = win
  globalThis.document = doc
  globalThis.EventSource = class extends EventTarget {}
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => {
    globalThis.window = originalWindow
    globalThis.document = originalDocument
    globalThis.EventSource = originalEventSource
  })

  const mod = await import('../src/diagnostics.ts?throttled')
  reads = 0
  writes = 0
  const stream = mod.openApiStream('/api/events', 'update')
  for (let i = 0; i < 20; i++) stream.dispatchEvent(new MessageEvent('update'))
  // Zero synchronous localStorage I/O during burst; in-memory counts update immediately.
  assert.equal(reads, 0)
  assert.equal(writes, 0)
  assert.equal(mod.getDiagnostics().page.streamEvents['GET /api/events · update'], 20)
  assert.equal(mod.getDiagnostics().lifetime.streamEvents['GET /api/events · update'], 20)
  assert.equal(entries.has('ashboard:diagnostics'), false)

  // Throttled timer flushes once after lifetimeFlushMs.
  t.mock.timers.tick(lifetimeFlushMs - 1)
  assert.equal(writes, 0)
  t.mock.timers.tick(1)
  assert.equal(reads, 1)
  assert.equal(writes, 1)
  assert.equal(JSON.parse(entries.get('ashboard:diagnostics')).data.streamEvents['GET /api/events · update'], 20)

  // Visible visibilitychange does not flush; hidden visibilitychange flushes immediately.
  stream.dispatchEvent(new MessageEvent('update'))
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(writes, 1)
  doc.visibilityState = 'hidden'
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(writes, 2)
  assert.equal(JSON.parse(entries.get('ashboard:diagnostics')).data.streamEvents['GET /api/events · update'], 21)

  // pagehide flushes immediately without waiting for the throttle timer.
  stream.dispatchEvent(new MessageEvent('update'))
  win.dispatchEvent(new Event('pagehide'))
  assert.equal(writes, 3)
  assert.equal(JSON.parse(entries.get('ashboard:diagnostics')).data.streamEvents['GET /api/events · update'], 22)

  // Cross-tab storage event merges remote totals with local unflushed delta.
  stream.dispatchEvent(new MessageEvent('update'))
  stream.dispatchEvent(new MessageEvent('update'))
  const remote = JSON.parse(entries.get('ashboard:diagnostics'))
  remote.data.streamEvents['GET /api/events · update'] = 30
  entries.set('ashboard:diagnostics', JSON.stringify(remote))
  const storageEvent = new Event('storage')
  storageEvent.key = 'ashboard:diagnostics'
  win.dispatchEvent(storageEvent)
  assert.equal(mod.getDiagnostics().lifetime.streamEvents['GET /api/events · update'], 32)
  t.mock.timers.tick(lifetimeFlushMs)
  assert.equal(JSON.parse(entries.get('ashboard:diagnostics')).data.streamEvents['GET /api/events · update'], 32)

  // resetLifetime cancels any pending flush and immediately persists empty counts.
  stream.dispatchEvent(new MessageEvent('update'))
  mod.resetLifetime()
  const writesAfterReset = writes
  assert.deepEqual(JSON.parse(entries.get('ashboard:diagnostics')).data.streamEvents, {})
  t.mock.timers.tick(lifetimeFlushMs * 2)
  assert.equal(writes, writesAfterReset)
})

test('failed reads or writes keep pending telemetry in memory until storage recovers', async t => {
  const entries = mockStorage(t)
  t.mock.method(console, 'warn', () => {})
  const stats = await import('../src/diagnostics.ts?blocked')
  stats.recordAnnouncement()
  stats.flushLifetime()
  const stored = () => JSON.parse(entries.get('ashboard:diagnostics')).data.announcements
  for (const method of ['getItem', 'setItem']) {
    const blocked = t.mock.method(globalThis.localStorage, method, () => { throw new Error('blocked') })
    stats.recordAnnouncement()
    stats.flushLifetime()
    blocked.mock.restore()
    assert.equal(stored(), 1)
  }
  assert.equal(stats.getDiagnostics().lifetime.announcements, 3)
  stats.flushLifetime()
  assert.equal(stored(), 3)
})

test('clearing lifetime preserves current cache reads and occupied bytes', t => {
  const entries = mockStorage(t)
  resetLifetime()
  const date = '2026-12-11'
  t.mock.method(Date, 'now', () => Date.parse(date + 'T14:30:00+08:00'))
  saveTurnover(date, [{ time: '09:30', total: 500, minute: 500, minute_change: null }])
  assert.equal(readTurnover('2026-12-12'), undefined)
  assert.equal(readTurnover(date).date, date)
  const bytes = Buffer.byteLength(entries.get('ashboard:previousTurnover:' + date))
  assert.deepEqual(getDiagnostics().page.caches.previousTurnover, { lookups: 2, hits: 1 })

  resetLifetime()
  assert.deepEqual(getDiagnostics().lifetime.caches.previousTurnover, { lookups: 0, hits: 0 })
  assert.equal(getDiagnostics().bytes.previousTurnover, bytes)
  assert.deepEqual(getDiagnostics().page.caches.previousTurnover, { lookups: 2, hits: 1 })
  assert.equal(readTurnover(date).date, date)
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

test('performance sampling tracks requests, SSE, drawing and cache activity only during the sample', async t => {
  const entries = mockStorage(t)
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const OriginalEventSource = globalThis.EventSource
  globalThis.EventSource = class extends EventTarget {}
  t.after(() => { globalThis.EventSource = OriginalEventSource })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    now += 50
    options?.signal?.throwIfAborted()
    return new Response(null, { status: url.endsWith('=bad') ? 503 : 200 })
  })

  await fetchApi('/api/before')
  const stream = openApiStream('/api/events', 'update')
  startPerformanceSample()
  const start = now
  await fetchApi('/api/series?date=2026-12-10&symbols=sh600000')
  await fetchApi('/api/series?symbols=bad')
  await assert.rejects(fetchApi('/api/series?symbols=sh000001', { signal: AbortSignal.abort() }))
  stream.dispatchEvent(new MessageEvent('update', { data: '行情' }))
  stream.dispatchEvent(new Event('error'))
  recordPageActivity({ hidden: false, focused: true, suspended: false, pip: true }, 'enterpictureinpicture')
  measureWork('完整分时图', () => { now += 3 })
  const finishPip = startTiming('work', '画中画 Canvas')
  now += 5
  finishPip('ok', { width: 780, height: 296 }, 'slide')
  recordCacheLookup('snapshot', true)

  const report = diagnosticReport({ pixelRatio: 3 })
  assert.match(report, /采样中.*\nHTTP 结束 3 次 · SSE 1 条/)
  assert.match(report, /已测处理耗时 50\.63 ms\/秒/)
  assert.match(report, /画中画绘制 5\.000 ms\/帧 · 125\.0 次重绘\/秒/)
  assert.doesNotMatch(report, /sh600000|sh000001|date=|observer/)
  const data = JSON.parse(report.slice(report.indexOf('{')))
  assert.equal(data.sample.requests['GET /api/series'].failed, 1)
  assert.equal(data.sample.pipFrames.slide.count, 1)
  assert.equal(data.sample.pipFrames.slide.activeMs, 5)
  assert.equal(data.sample.pipFrames.slide.totalMs, 5)
  assert.equal(data.sample.slow, null)
  assert.equal(data.sample.caches.snapshot.hits, 1)
  assert.deepEqual(data.page, getDiagnostics().page)
  assert.deepEqual(data.lifetime, getDiagnostics().lifetime)
  assert.equal(getPerformanceSample().end, undefined)

  const outstanding = startTiming('requests', 'GET /api/late')
  stopPerformanceSample()
  const result = getPerformanceSample()
  now += 1000
  assert.match(diagnosticReport({}), /采样结束 0.2 秒/)
  outstanding()
  stream.dispatchEvent(new MessageEvent('update', { data: 'later' }))
  assert.equal(getPerformanceSample().end - start, 158)
  assert.deepEqual([...result.requests], [['GET /api/series', {
    count: 3, totalMs: 150, maxMs: 50, failed: 1, aborted: 1,
  }]])
  assert.deepEqual(result.streams.get('GET /api/events · update'), { messages: 1, bytes: 6, errors: 0 })
  assert.equal(result.streams.get('GET /api/events').errors, 1)
  assert.deepEqual(result.work.get('完整分时图'), { count: 1, totalMs: 3, maxMs: 3 })
  assert.deepEqual(result.work.get('画中画 Canvas'), { count: 1, totalMs: 5, maxMs: 5 })
  assert.deepEqual(result.canvas, { width: 780, height: 296 })
  assert.deepEqual(result.caches.get('snapshot'), { reads: 1, hits: 1 })
  flushLifetime()
  assert.equal(JSON.parse(entries.get('ashboard:diagnostics')).data.work, undefined)

  startPerformanceSample()
  assert.equal(getPerformanceSample().work.size, 0)
  assert.equal(getPerformanceSample().requests.size, 0)
  stopPerformanceSample()
})

test('performance sampling measures time spent in the background and drains browser entries on stop', t => {
  let now = 100
  t.mock.method(performance, 'now', () => now)
  const originalDocument = globalThis.document
  const originalWindow = globalThis.window
  const cancel = globalThis.cancelAnimationFrame
  globalThis.window = new EventTarget()
  globalThis.cancelAnimationFrame = () => {}
  const originalObserver = globalThis.PerformanceObserver
  const page = new EventTarget()
  page.hidden = false
  page.hasFocus = () => !page.hidden
  globalThis.document = page
  const stop = observePageActivity(recordPageActivity)
  let disconnects = 0
  globalThis.PerformanceObserver = class {
    static supportedEntryTypes = ['resource', 'longtask']
    observe(options) {
      assert.deepEqual(options.entryTypes, ['resource', 'longtask'])
    }
    takeRecords() {
      return [
        { entryType: 'resource', startTime: 50, transferSize: 100, decodedBodySize: 200 },
        { entryType: 'resource', startTime: 115, transferSize: 40, decodedBodySize: 80 },
        { entryType: 'longtask', startTime: 120, duration: 55 },
      ]
    }
    disconnect() { disconnects++ }
  }
  t.after(() => {
    stop()
    globalThis.window = originalWindow
    globalThis.cancelAnimationFrame = cancel
    globalThis.document = originalDocument
    globalThis.PerformanceObserver = originalObserver
  })

  startPerformanceSample()
  now = 200
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  now = 300
  startTiming('requests', 'GET /api/series')()
  recordStreamTraffic('update', '{}')
  assert.equal(getPerformanceSample().suspendedMs, 100)
  now = 700
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  now = 1000
  stopPerformanceSample()

  const result = getPerformanceSample()
  assert.equal(result.hiddenMs, 500)
  assert.equal(result.suspendedMs, 500)
  assert.equal(result.unfocusedMs, 500)
  assert.equal(result.suspendedRequests['GET /api/series'], 1)
  assert.equal(result.suspendedMessages.update, 1)
  assert.equal(result.slowEntry, 'longtask')
  assert.deepEqual(result.resources, { count: 1, transferBytes: 40, bodyBytes: 80 })
  assert.deepEqual(result.slow, { count: 1, totalMs: 55, maxMs: 55 })
  assert.equal(disconnects, 1)
})

test('intraday diagnostics group symbols by caller without splitting HTTP totals', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ A: { symbol: 'A', trade_date: '2026-12-18' } }))
  startPerformanceSample()
  for (const options of [{}, { source: '个股' }, { review: true }]) {
    await fetchLine('A', '2026-12-18', options)
  }
  stopPerformanceSample()
  const { requests, intradayRequests } = getPerformanceSample()
  assert.equal(requests.get('GET /api/series').count, 3)
  assert.deepEqual([...intradayRequests.keys()], ['大盘 · A', '个股 · A', '复盘 · A'])
})
