import assert from 'node:assert/strict'
import test from 'node:test'
import { readTurnover, saveTurnover, clearMarketCache } from '../src/market/market-cache.ts'
import { diagnosticReport, resetTelemetry, flushTelemetry } from '../src/telemetry.ts'
import { fetchJson, fetchParsed } from '../src/fetch-json.ts'
import { profileLoader } from '../src/charts/profile-loader.ts'

const key = 'ashboard:diagnostics:v2'
const update = 'GET /api/events · update'

function mockStorage(t) {
  const entries = new Map()
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return entries.size
      },
      key: index => [...entries.keys()][index] ?? null,
      getItem: name => entries.get(name),
      setItem: (name, value) => entries.set(name, value),
      removeItem: name => entries.delete(name),
    },
  })
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage)
    else delete globalThis.localStorage
  })
  return entries
}

test('counts HTTP failures and latency without storing symbols, trade dates, screen keys or query parameters', async t => {
  const entries = mockStorage(t)
  const stats = await import('../src/telemetry.ts?http')
  let now = 0
  t.mock.method(performance, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    now += 25
    options?.signal?.throwIfAborted()
    if (url.endsWith('offline')) throw new TypeError('network')
    return new Response(null, { status: url.endsWith('bad') ? 503 : 200 })
  })
  await stats.fetchApi('/api/series?symbols=sh600000')
  await stats.fetchApi('/api/series?symbols=bad')
  await assert.rejects(stats.fetchApi('/api/series?symbols=offline'))
  await assert.rejects(stats.fetchApi('/api/series', { signal: AbortSignal.abort() }))
  await stats.fetchApi('/api/candles/sh600000')
  await stats.fetchApi('/api/price-profile/sh600000?days=20')
  await stats.fetchApi('/api/state/2026-12-10')
  await stats.fetchApi('/api/anomalies/2026-12-10/history')
  for (const path of ['tv/request', 'tv/pair', 'tv/send', 'office/send']) {
    await stats.fetchApi('/api/config/screens/' + path, { method: 'POST' })
  }
  const report = stats.diagnosticReport()
  assert.match(report, /分时走势与成交额 · 4 · 2 · 25\.0/)
  assert.match(report, /个股、ETF 与指数日 K · 1/)
  assert.match(report, /个股分价成交 · 1/)
  assert.match(report, /复盘行情 · 1/)
  assert.match(report, /历史异动 · 1/)
  assert.match(report, /向大屏发送配置 · 2/)
  stats.flushTelemetry()
  assert.doesNotMatch(entries.get(key), /sh600000|symbols|2026-12-10|tv|office/)
  assert.doesNotMatch(report, /sh600000|symbols|tv|office/)
})

test('only completed bodies contribute to read, processing and decoded byte averages, even after transfer', async t => {
  const entries = mockStorage(t)
  resetTelemetry()
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const url = '/api/series?symbols=sh600000'
  const json = '{"名":"价"}'
  const bodies = [json, json, 'bad', json]
  t.mock.method(globalThis, 'fetch', async () => {
    now += 10
    const response = new Response(bodies.shift(), { headers: { 'Content-Length': '9' } })
    const read = response.arrayBuffer.bind(response)
    t.mock.method(response, 'arrayBuffer', () => {
      now += 4
      return read()
    })
    return response
  })
  assert.deepEqual(await fetchJson(url), { 名: '价' })
  await fetchParsed(url, undefined, async buffer => {
    now += 6
    structuredClone(buffer, { transfer: [buffer] })
  })
  await assert.rejects(fetchJson(url), SyntaxError)
  const controller = new AbortController()
  await assert.rejects(
    fetchParsed(url, controller.signal, () => controller.abort()),
    { name: 'AbortError' },
  )
  flushTelemetry()
  const fresh = await import('../src/telemetry.ts?body')
  assert.match(fresh.diagnosticReport(), /分时走势与成交额 · 2 · 4\.0 · 3\.0 · 13 B/)
  assert.doesNotMatch(entries.get(key), /价|symbols|sh600000/)
})

test('profile draw is counted once per loaded range at the first SVG mount, including incremental responses', async t => {
  const entries = mockStorage(t)
  resetTelemetry()
  let now = 0
  t.mock.method(performance, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async url => {
    now += 20
    const delta = url.includes('&base=version1')
    const date = delta ? '2026-12-24' : '2026-12-25'
    const headers = delta ? { 'X-Profile-Base': 'version1' } : { 'X-Profile-Version': 'version1' }
    return Response.json([{ date, cells: { 520: { 3: [5] } }, state: 'ready', close: null }], { headers })
  })
  const load = profileLoader('sh600000')
  const signal = new AbortController().signal
  const first = await load('20', signal)
  assert.equal(first.days[0].lots, 5)
  first.onDraw(null)
  assert.doesNotMatch(diagnosticReport(), /分价图均值/)
  now += 9
  first.onDraw({})
  now += 100
  first.onDraw(null)
  first.onDraw({})
  const next = await load('30', signal)
  assert.equal(next.days.length, 2)
  now += 4
  next.onDraw({})
  const report = diagnosticReport()
  assert.match(report, /20 日 · 1 · 9\.0 · 29\.0/)
  assert.match(report, /30 日 · 1 · 4\.0 · 24\.0/)
  assert.match(report, /个股分价成交 · 2 · 0\.0 · 0\.0 · \d+ B/)
  flushTelemetry()
  assert.doesNotMatch(entries.get(key), /sh600000|version1|2026-12/)
  resetTelemetry()
  assert.doesNotMatch(diagnosticReport(), /分价图均值|响应体均值/)
})

test('SSE bursts stay in memory until the 2 s timer, hidden visibilitychange or pagehide, merging other tabs at flush', async t => {
  const entries = mockStorage(t)
  const reads = t.mock.method(localStorage, 'getItem').mock
  const writes = t.mock.method(localStorage, 'setItem').mock
  const original = { window: globalThis.window, document: globalThis.document, EventSource: globalThis.EventSource }
  const window = new EventTarget()
  const document = new EventTarget()
  Object.assign(globalThis, { window, document })
  globalThis.EventSource = class extends EventTarget {}
  t.after(() => Object.assign(globalThis, original))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stats = await import('../src/telemetry.ts?throttled')
  reads.resetCalls()
  const stream = stats.openApiStream('/api/events', 'update', 'snapshot', 'alerts')
  stream.dispatchEvent(new Event('open'))
  stream.dispatchEvent(new Event('error'))
  stream.dispatchEvent(new Event('open'))
  stream.dispatchEvent(new Event('snapshot'))
  stream.dispatchEvent(new Event('alerts'))
  const push = () => stream.dispatchEvent(new MessageEvent('update'))
  for (let i = 0; i < 20; i++) push()
  assert.match(stats.diagnosticReport(), /行情增量推送 · 20/)
  assert.equal(reads.callCount(), 0)
  assert.equal(writes.callCount(), 0)
  t.mock.timers.tick(1999)
  assert.equal(writes.callCount(), 0)
  t.mock.timers.tick(1)
  const stored = () => JSON.parse(entries.get(key)).data
  assert.equal(reads.callCount(), 1)
  assert.equal(writes.callCount(), 1)
  assert.deepEqual(stored(), {
    'GET /api/events': 2,
    'GET /api/events · snapshot': 1,
    'GET /api/events · alerts': 1,
    [update]: 20,
  })

  push()
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(writes.callCount(), 1)
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(stored()[update], 21)
  push()
  window.dispatchEvent(new Event('pagehide'))
  assert.equal(stored()[update], 22)
  assert.equal(writes.callCount(), 3)

  push()
  push()
  const remote = JSON.parse(entries.get(key))
  remote.data[update] = 30
  entries.set(key, JSON.stringify(remote))
  window.dispatchEvent(Object.assign(new Event('storage'), { key }))
  assert.match(stats.diagnosticReport(), /行情增量推送 · 32/)
  t.mock.timers.tick(2000)
  assert.equal(stored()[update], 32)

  push()
  stats.resetTelemetry()
  const afterReset = writes.callCount()
  assert.deepEqual(stored(), {})
  t.mock.timers.tick(4000)
  assert.equal(writes.callCount(), afterReset)
})

test('a fresh page restores counts, combines frame times and retains the longest frame', async t => {
  mockStorage(t)
  const first = await import('../src/telemetry.ts?first')
  first.recordAlertCount(5)
  first.recordAnnouncement()
  first.recordPipFrame(4)
  first.recordCacheLookup('snapshot', true)
  first.flushTelemetry()
  const second = await import('../src/telemetry.ts?second')
  second.recordPipFrame(2)
  second.recordCacheLookup('snapshot', false)
  second.flushTelemetry()
  const report = second.diagnosticReport()
  assert.match(report, /报警 5 条 · 播报 1 次/)
  assert.match(report, /画中画 2 帧 · 平均 3\.00 ms · 最长 4\.00 ms/)
  assert.match(report, /行情快照 · 1 · 2 · —/)
  second.resetTelemetry()
  const third = await import('../src/telemetry.ts?third')
  assert.deepEqual(third.getTelemetry().tables, [])
  assert.doesNotMatch(third.diagnosticReport(), /画中画/)
})

test('failed reads or writes keep pending telemetry in memory until storage recovers', async t => {
  const entries = mockStorage(t)
  t.mock.method(console, 'warn', () => {})
  const stats = await import('../src/telemetry.ts?blocked')
  stats.recordAnnouncement()
  stats.flushTelemetry()
  const stored = () => JSON.parse(entries.get(key)).data.announcements
  for (const method of ['getItem', 'setItem']) {
    const blocked = t.mock.method(localStorage, method, () => {
      throw new Error('blocked')
    })
    stats.recordAnnouncement()
    stats.flushTelemetry()
    blocked.mock.restore()
    assert.equal(stored(), 1)
  }
  assert.match(stats.diagnosticReport(), /播报 3 次/)
  stats.flushTelemetry()
  assert.equal(stored(), 3)
})

test('clearing telemetry preserves occupied bytes until the underlying cache is cleared', t => {
  const entries = mockStorage(t)
  resetTelemetry()
  const date = '2026-12-11'
  t.mock.method(Date, 'now', () => Date.parse(date + 'T14:30:00+08:00'))
  saveTurnover(date, [{ time: '09:30', total: 500, minute: 500, minute_change: null }])
  assert.equal(readTurnover('2026-12-12'), undefined)
  assert.equal(readTurnover(date).date, date)
  const bytes = Buffer.byteLength(entries.get('ashboard:previousTurnover:' + date))
  assert.ok(diagnosticReport().includes('上日成交额 · 1 · 2 · ' + bytes + ' B'))
  resetTelemetry()
  assert.ok(diagnosticReport().includes('上日成交额 · 0 · 0 · ' + bytes + ' B'))
  assert.equal(readTurnover(date).date, date)
  clearMarketCache()
  assert.match(diagnosticReport(), /上日成交额 · 1 · 1 · 0 B/)
})
