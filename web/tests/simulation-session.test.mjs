import test from 'node:test'
import assert from 'node:assert/strict'

// 模拟页面在首个模块加载前选定存储，独立进程避免影响其他用例。
globalThis.location = new URL('http://localhost/?simulate=1')
const { SimulationController } = await import('../src/simulation/session.ts')
const { marketNow, setMarketClock, afterMarketDelay } = await import('../src/market/market-time.ts')
const { setTransport, network } = await import('../src/api-transport.ts')
const { fetchJson } = await import('../src/fetch-json.ts')
const { diagnosticReport, flushTelemetry, resetTelemetry } = await import('../src/telemetry.ts')
const { subscribeMarket } = await import('../src/market/market-stream.ts')
const { MarketSyncEngine } = await import('../src/market/market-sync.ts')
const { watchEtfActivity } = await import('../src/etf/etf-minutes.ts')
const { subscribeAlertPlan, securitySeries, resetSecuritySession } = await import('../src/securities/security-series.ts')
const { clearMarketCache, saveSnapshot, readSnapshot } = await import('../src/market/market-cache.ts')
const { recordAlerts, readAlertHistory } = await import('../src/alerts/alert-history.ts')
const { createStore } = await import('../src/storage.ts')
const { AlertBook } = await import('../src/alerts/alert-book.ts')
const { AlertEngine } = await import('../src/alerts/alert-engine.ts')
const { subscriptionPlan } = await import('../src/market/subscription-plan.ts')

const day = '2026-12-14'
const stock = { symbol: 'sh600601', name: '方正科技', kind: 'stock' }
const etf = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
const at = time => Date.parse(day + 'T' + time + '+08:00')
const settle = () => new Promise(resolve => setImmediate(resolve))

function session(t) {
  const controller = new SimulationController(day, [stock, etf], mount)
  function mount() {
    setMarketClock(controller)
    setTransport(controller.transport)
  }
  mount()
  t.after(() => {
    resetSecuritySession()
    clearMarketCache()
    setTransport(network)
    setMarketClock()
    resetTelemetry()
  })
  return controller
}

test('模拟快进逐分钟经过真实订阅和分时同步，关闭后停止接收，未支持的行情不回源', async t => {
  const c = session(t)
  const network = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('unexpected network')
  })
  const phases = [],
    frames = [],
    ticks = []
  let latest
  const sync = new MarketSyncEngine(view => {
    latest = view
  })
  const stop = subscribeMarket(
    state => sync.snapshot(state),
    patch => {
      assert.ok(!('points' in patch.quotes.sh000001))
      phases.push(patch.phase)
      sync.update(patch)
    },
    () => {},
    () => {},
  )
  const stopEtf = watchEtfActivity(day, frame => frames.push(frame))
  await settle()
  assert.equal(latest.phase, 'preopen')
  assert.ok(latest.quotes.N225.points.length)
  const stream = c.transport.stream('/api/stock-quotes/events?symbols=sh600601')
  stream.onmessage = event => ticks.push(JSON.parse(event.data))
  await settle()
  await c.seek(at('09:32:10'))
  await settle()
  assert.deepEqual(phases, ['open', 'open', 'open', 'open'])
  assert.deepEqual(
    latest.turnover.points.map(p => p.time),
    ['09:31', '09:32'],
  )
  assert.equal(frames.at(-1).rows[0].latest, 1)
  assert.equal(ticks.length, 5)
  assert.deepEqual(ticks.at(-1), [c.quote(stock.symbol)])
  const candles = await fetchJson('/api/candles/sh600601?limit=5')
  const days = await fetchJson('/api/price-profile/sh600601?days=5')
  assert.deepEqual(
    candles.map(row => row.close),
    days.map(row => row.close),
  )
  assert.equal(
    (await fetchJson('/api/breadth/distribution')).bins.reduce((sum, row) => sum + row.count, 0),
    1,
  )
  assert.equal((await c.transport.fetch('/api/analysis/tasks', { method: 'POST' })).status, 404)
  await assert.rejects(fetchJson('/api/series', AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(network.mock.callCount(), 0)
  stop()
  stopEtf()
  stream.close()
  await c.seek(at('09:33'))
  assert.equal(ticks.length, 5)
  assert.equal(phases.length, 4)
  assert.equal(frames.at(-1).rows[0].latest, 1)
})

test('暂停时连续改价经过正式报价订阅触发上穿，回退保留此前的操作并舍弃未来', async t => {
  const c = session(t)
  await c.seek(at('09:31'))
  const book = new AlertBook([{ id: 'above', kind: 'above', target: stock, minutes: 1, enabled: true, threshold: 10 }], [])
  const engine = new AlertEngine()
  const hits = []
  const stop = subscribeAlertPlan(day, subscriptionPlan(book), () => {
    const quote = securitySeries(day, stock.symbol).liveQuote
    const result = engine.evaluate(
      book,
      { trade_date: day, phase: 'open', anomalies: { items: [] } },
      { quotes: [quote], now: marketNow() },
    )
    hits.push(...result.immediate)
  })
  await settle()
  c.select(stock.symbol)
  c.setTrend('up')
  c.setPrice(9.8)
  c.setPrice(10.01)
  assert.equal(hits.length, 1)
  assert.equal(marketNow(), at('09:31:00.002'))
  stop()
  await c.seek(at('09:34'))
  const expected = c.quote(stock.symbol)
  await c.seek(at('09:35'))
  c.setPrice(100)
  c.select(etf.symbol)
  await c.seek(at('09:34'))
  assert.deepEqual(c.quote(stock.symbol), expected)
  assert.equal(c.symbol, stock.symbol)
  assert.equal(c.trend, 'up')
  await c.seek(at('09:36'))
  assert.ok(c.quote(stock.symbol).price < 11)
  c.reset()
  assert.equal(c.symbol, undefined)
  assert.equal(c.trend, 'random')
  assert.equal(marketNow(), at('09:29:50'))
})

test('快进中途上穿后回落，规则仍在上穿的那一分钟触发', async t => {
  const c = session(t)
  await c.seek(at('09:30'))
  const book = new AlertBook([{ id: 'cross', kind: 'above', target: stock, minutes: 1, enabled: true, threshold: 86.1 }], [])
  const engine = new AlertEngine()
  const hits = []
  const stop = subscribeAlertPlan(day, subscriptionPlan(book), () => {
    const quote = securitySeries(day, stock.symbol).liveQuote
    const result = engine.evaluate(
      book,
      { trade_date: day, phase: 'open', anomalies: { items: [] } },
      { quotes: [quote], now: marketNow() },
    )
    if (result.immediate.length) hits.push(marketNow())
  })
  await settle()
  assert.ok(c.quote(stock.symbol).price < 86.1)
  await c.seek(at('09:32'))
  assert.ok(c.quote(stock.symbol).price < 86.1)
  assert.deepEqual(hits, [at('09:31')])
  stop()
})

test('时钟可暂停，市场定时任务在快进中到期，真实计时不推进模拟行情', async t => {
  const c = session(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  afterMarketDelay(10000, () => calls.push(marketNow()))
  t.mock.timers.tick(5000)
  assert.equal(marketNow(), at('09:29:50'))
  c.toggle()
  t.mock.timers.tick(1000)
  t.mock.timers.tick(1000)
  c.toggle()
  assert.equal(marketNow(), at('09:29:52'))
  await c.seek(at('09:30'))
  assert.deepEqual(calls, [at('09:30')])
})

test('行情、报警和诊断使用会话内存，清空不影响实盘，同一页面设置仍写正式存储', async t => {
  const entries = new Map([
    ['ashboard:diagnostics:v2', 'real'],
    ['ashboard:snapshot:' + day, 'real'],
    ['ashboard:alert-history:' + day, 'real'],
  ])
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => entries.get(key),
      setItem: (key, data) => entries.set(key, data),
      removeItem: key => entries.delete(key),
      get length() {
        return entries.size
      },
      key: index => [...entries.keys()][index],
    },
  })
  t.after(() => delete globalThis.localStorage)
  const c = session(t)
  const stop = subscribeMarket(
    saveSnapshot,
    () => {},
    () => {},
    () => {},
  )
  await settle()
  assert.equal(readSnapshot().source, 'simulation')
  recordAlerts([], [{ id: 1, name: '测试', event: '上穿' }], c.now)
  assert.equal(readAlertHistory().length, 1)
  flushTelemetry()
  assert.match(diagnosticReport(), /模拟市场/)
  assert.doesNotMatch(diagnosticReport(), /设备时钟偏差/)
  const pref = createStore({ key: 'prefs', version: 1, validate: () => true })
  pref.write('new')
  assert.equal(JSON.parse(entries.get('prefs:v1')).data, 'new')
  stop()
  clearMarketCache()
  resetTelemetry()
  assert.equal(readSnapshot(), undefined)
  assert.equal(readAlertHistory().length, 0)
  assert.deepEqual([...entries.values()].slice(0, 3), ['real', 'real', 'real'])
})
