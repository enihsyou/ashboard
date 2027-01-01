import test from 'node:test'
import assert from 'node:assert/strict'

// 模拟页面在首个模块加载前选定存储，独立进程避免影响其他用例。
globalThis.location = new URL('http://localhost/?simulate=1')
const { SimulationController } = await import('../src/simulation/session.ts')
const { marketNow, setMarketClock, afterMarketDelay, marketFrame } = await import('../src/market/market-time.ts')
const { setTransport, network } = await import('../src/api-transport.ts')
const { fetchJson } = await import('../src/fetch-json.ts')
const { diagnosticReport, flushTelemetry, resetTelemetry } = await import('../src/telemetry.ts')
const { subscribeMarket } = await import('../src/market/market-stream.ts')
const { MarketSyncEngine, MarketUpdates } = await import('../src/market/market-sync.ts')
const { matchingHs300 } = await import('../src/market/funding.ts')
const { fetchSeries } = await import('../src/market/intraday.ts')
const { watchEtfActivity } = await import('../src/etf/etf-minutes.ts')
const { subscribeAlertPlan, securitySeries, resetSecuritySession } = await import('../src/securities/security-series.ts')
const { clearMarketCache, saveSnapshot, readSnapshot } = await import('../src/market/market-cache.ts')
const { recordAlerts, readAlertHistory } = await import('../src/alerts/alert-history.ts')
const { createStore } = await import('../src/storage.ts')
const { AlertBook } = await import('../src/alerts/alert-book.ts')
const { AlertEngine } = await import('../src/alerts/alert-engine.ts')
const { AlertSources } = await import('../src/alerts/alert-sources.ts')
const { AnnouncementScheduler } = await import('../src/alerts/announcement-scheduler.ts')
const { AudioPlayer } = await import('../src/alerts/audio-player.ts')
const { speechStatusView } = await import('../src/alerts/speech-status.ts')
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

test('暂停时连续改价经过正式报价订阅触发上穿，向后调时不重建市场，重置才从头开始', async t => {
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
  assert.equal(marketNow(), at('09:31'))
  stop()
  await c.seek(at('09:34'))
  await c.seek(at('09:35'))
  c.setPrice(100)
  c.select(etf.symbol)
  const transport = c.transport
  await c.seek(at('09:34'))
  assert.equal(marketNow(), at('09:35'))
  assert.equal(c.transport, transport)
  assert.equal(c.quote(stock.symbol).price, 100)
  assert.equal(c.symbol, etf.symbol)
  c.reset()
  assert.equal(c.symbol, undefined)
  assert.equal(c.trend, 'random')
  assert.equal(marketNow(), at('09:29:50'))
})

test('分钟末连续改价不提前结算，下一分钟仍有独立的报价时间', async t => {
  const c = session(t)
  await c.seek(at('09:31:59.999'))
  c.select(stock.symbol)
  const stamps = []
  const stream = c.transport.stream('/api/stock-quotes/events?symbols=' + stock.symbol)
  stream.onmessage = event => stamps.push(Date.parse(JSON.parse(event.data)[0].feed.as_of))
  await settle()
  c.setPrice(12)
  c.setPrice(13)
  assert.equal(c.now, at('09:31:59.999'))
  assert.equal((await fetchSeries(day, [stock.symbol]))[stock.symbol].points.at(-1).time, '09:31')
  await c.seek(at('09:32'))
  assert.equal(stamps.length, 4)
  assert.ok(stamps.slice(1).every((stamp, i) => stamp > stamps[i]))
  assert.equal(stamps.at(-1), at('09:32'))
  assert.equal(c.quote(stock.symbol).price, 13)
  stream.close()
})

test('小时快进期间时钟始终显示目标，追加滚动不会丢失', async t => {
  const c = session(t)
  const first = at('10:29:50')
  const last = at('10:30:50')
  const displays = new Set()
  c.subscribe(() => displays.add(c.displayTime))
  const advancing = c.seek(first)
  assert.equal(c.seeking, true)
  assert.equal(c.displayTime, first)
  await c.seek(last)
  await advancing
  assert.deepEqual([...displays], [first, last])
  assert.equal(marketNow(), last)
  assert.equal(c.seeking, false)
})

test('快进中途上穿后回落，规则仍在上穿的那一分钟触发', async t => {
  const c = session(t)
  await c.seek(at('09:30'))
  const book = new AlertBook([{ id: 'cross', kind: 'above', target: stock, minutes: 1, enabled: true, threshold: 86 }], [])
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
  assert.ok(c.quote(stock.symbol).price < 86)
  await c.seek(at('09:32'))
  assert.ok(c.quote(stock.symbol).price < 86)
  assert.deepEqual(hits, [at('09:31')])
  stop()
})

function mockClock(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  t.mock.method(performance, 'now', () => Date.now())
  return ms => {
    for (let i = 0; i < ms; i++) t.mock.timers.tick(1)
  }
}

test('模拟续取只传末点和新增分钟，混合首次请求、改价和收盘撮合后与完整分时一致', async t => {
  const c = session(t)
  const symbols = ['sh000001', 'HZ5017', stock.symbol, etf.symbol, 'breadth', 'funding', 'turnover']
  await c.seek(at('14:55'))
  const initial = await fetchSeries(day, symbols)
  c.select(stock.symbol)
  c.setPrice(12.34)
  await c.seek(at('14:56'))
  const cursors = symbols.map(key => initial[key].cursor)
  const delta = await fetchJson('/api/series?date=' + day + '&symbols=' + symbols + '&cursors=' + cursors)
  for (const key of symbols) {
    assert.equal(delta[key].replace_from, initial[key].points.length - 1, key)
    assert.equal(delta[key].points.length, 2, key)
  }
  delete initial.HZ5017
  const next = await fetchSeries(day, symbols, { previous: initial })
  assert.deepEqual(next, await fetchSeries(day, symbols))
  assert.equal(next[stock.symbol].points.at(-2).price, 12.34)
  await c.seek(at('15:00'))
  assert.deepEqual(await fetchSeries(day, symbols, { previous: next }), await fetchSeries(day, symbols))
})

test('不等 ETF 目录也能模拟放量，迟到的搜索结果沿用已有分时，不重复添加', async () => {
  const c = new SimulationController(day, [stock], () => {})
  const other = { ...etf, symbol: 'sz159915' }
  await c.seek(at('10:00'))
  const before = c.quote(etf.symbol)
  assert.ok(before.price > 0)
  c.addEtfs([etf, other])
  assert.deepEqual(c.catalog, [stock, etf, other])
  assert.deepEqual(c.quote(etf.symbol), before)
  const series = await c.transport.fetch('/api/series?date=' + day + '&symbols=' + other.symbol)
  assert.equal((await series.json())[other.symbol].points.length, 30)
})

test('高速播放对齐绘制帧，停帧后仍逐分钟发报价，暂停取消两种唤醒', async t => {
  const c = session(t)
  await c.seek(at('09:30'))
  const tick = mockClock(t)
  const frames = new Map()
  let id = 0
  globalThis.requestAnimationFrame = draw => {
    frames.set(++id, draw)
    return id
  }
  globalThis.cancelAnimationFrame = key => frames.delete(key)
  t.after(() => {
    delete globalThis.requestAnimationFrame
    delete globalThis.cancelAnimationFrame
  })
  const draw = () => {
    assert.equal(frames.size, 1)
    const [key, callback] = frames.entries().next().value
    frames.delete(key)
    callback(performance.now())
  }
  const quotes = []
  const stream = c.transport.stream('/api/stock-quotes/events?symbols=sh600601')
  await settle()
  stream.onmessage = () => quotes.push(c.now)
  c.setSpeed(300)
  c.toggle()
  tick(8)
  draw()
  assert.equal(c.now, at('09:30'))
  tick(10)
  draw()
  assert.equal(c.now, at('09:30:05'))
  tick(50)
  draw()
  assert.equal(c.now, at('09:30:20'))
  tick(332)
  assert.deepEqual(quotes, [at('09:31'), at('09:32')])
  c.toggle()
  tick(500)
  assert.equal(frames.size, 0)
  assert.equal(c.now, at('09:32'))
  stream.close()
})

test('60 倍速每秒走完 60 个刻度，300 倍速每次走 5 秒', async t => {
  const c = session(t)
  await c.seek(at('09:30'))
  const tick = mockClock(t)
  for (const speed of [60, 300]) {
    c.setSpeed(speed)
    c.toggle()
    const start = c.now
    const times = []
    const stop = c.subscribe(() => times.push(c.now - start))
    tick(1000)
    stop()
    c.toggle()
    assert.deepEqual(
      times,
      Array.from({ length: 60 }, (_, i) => (i + 1) * (speed / 60) * 1000),
    )
  }
})

test('300 倍速开盘和复市的首笔证券报警订阅先于看板刷新，午休和收盘同步解除', async t => {
  const c = session(t)
  const sources = new AlertSources(evaluate)
  const plan = subscriptionPlan(
    new AlertBook([{ id: 'cross', kind: 'above', target: stock, minutes: 1, enabled: true, threshold: 86 }], []),
  )
  let shown, activeDay
  const updates = new MarketUpdates(view => (shown = view.phase))
  const sync = new MarketSyncEngine(view => updates.receive(view))
  function evaluate() {
    activeDay = sources.sync(updates.latest, plan)
  }
  updates.subscribe(evaluate)
  const stop = subscribeMarket(
    state => sync.snapshot(state),
    patch => sync.update(patch),
    updates.alert,
    () => {},
  )
  await settle()
  const tick = mockClock(t)
  c.setSpeed(300)
  for (const [time, previous, open] of [
    ['09:29:50', 'preopen', true],
    ['11:29:50', 'open', false],
    ['12:59:50', 'break', true],
    ['14:59:50', 'open', false],
  ]) {
    await c.seek(at(time))
    await settle()
    c.toggle()
    tick(34)
    await settle()
    assert.equal(shown, previous)
    assert.equal(activeDay, open ? day : undefined)
    const quotes = sources.inputs(activeDay, plan).quotes
    assert.deepEqual(quotes, open ? [c.quote(stock.symbol)] : [])
    c.toggle()
  }
  sources.stop()
  stop()
  sync.stop()
  updates.cancel()
})

test('300 倍速合并看板和 ETF 绘制，中间一分钟的上穿仍触发报警并保留分时点', async t => {
  const c = session(t)
  await c.seek(at('09:30'))
  const target = { symbol: 'sz399001', kind: 'index', name: '深证成指' }
  const threshold = 8969.5
  const book = new AlertBook([{ id: 'cross', kind: 'above', target, minutes: 1, enabled: true, threshold }], [])
  const engine = new AlertEngine()
  const views = []
  const updates = new MarketUpdates(view => views.push(view))
  const hits = []
  const minutes = new Set()
  const stopAlerts = updates.subscribe(() => {
    const now = marketNow()
    minutes.add(now)
    hits.push(...engine.evaluate(book, updates.latest, { now }).immediate)
  })
  const sync = new MarketSyncEngine(view => updates.receive(view))
  const stop = subscribeMarket(
    state => sync.snapshot(state),
    patch => sync.update(patch),
    updates.alert,
    () => {},
  )
  const etfs = []
  const overlay = marketFrame(value => etfs.push(value))
  const stopEtfs = watchEtfActivity(day, data => overlay.push(data.rows[0].latest))
  await settle()
  minutes.clear()
  views.length = etfs.length = 0
  const tick = mockClock(t)
  c.setSpeed(300)
  c.toggle()
  for (let i = 0; i < 5; i++) {
    tick(200)
    await settle()
  }
  assert.deepEqual([...minutes], ['09:31', '09:32', '09:33', '09:34', '09:35'].map(at))
  assert.deepEqual(
    hits.map(hit => hit.at),
    [at('09:32'), at('09:34')],
  )
  assert.deepEqual(etfs, [0, 2])
  assert.deepEqual(
    views.map(view => Date.parse(view.generated_at)),
    [at('09:31'), at('09:33')],
  )
  assert.ok(views.every(view => view.quotes[target.symbol].price < threshold))
  const points = views.at(-1).quotes[target.symbol].points
  assert.deepEqual(
    points.map(point => point.time),
    ['09:30', '09:31', '09:32', '09:33'],
  )
  assert.ok(points[2].price > threshold)
  c.toggle()
  assert.deepEqual(etfs, [0, 2, 4])
  assert.equal(views.length, 3)
  assert.equal(views.at(-1).turnover.points.at(-1).time, '09:35')
  stopAlerts()
  stopEtfs()
  stop()
  sync.stop()
  updates.cancel()
  overlay.cancel()
})

test('高速播放的末笔在改价、换档、编辑时立即显示，解除订阅或重置丢弃待画数据', async t => {
  const c = session(t)
  await c.seek(at('09:30'))
  const tick = mockClock(t)
  const prices = []
  const frame = marketFrame(price => prices.push(price))
  c.select(stock.symbol)
  const stream = c.transport.stream('/api/stock-quotes/events?symbols=' + stock.symbol)
  await settle()
  stream.onmessage = event => frame.push(JSON.parse(event.data)[0].price)
  c.setSpeed(300)
  c.toggle()
  tick(200)
  assert.deepEqual(prices, [])
  c.setPrice(12.34)
  assert.deepEqual(prices, [12.34])
  tick(200)
  c.setSpeed(60)
  assert.deepEqual(prices, [12.34, c.quote(stock.symbol).price])
  tick(334)
  assert.equal(prices.length, 2)
  c.editTime(true)
  assert.equal(prices.length, 3)
  c.editTime(false)
  tick(334)
  frame.cancel()
  tick(20)
  assert.equal(prices.length, 3)
  tick(312)
  c.reset()
  c.toggle()
  tick(100)
  c.toggle()
  assert.equal(prices.length, 3)
  stream.close()
})

test('300 倍速保留每分钟行情，涨跌速榜至少停留五个真实秒，手动快进到位立即重排', async t => {
  const c = session(t)
  await c.seek(at('09:30'))
  const tick = mockClock(t)
  const updates = []
  let initial
  const stop = subscribeMarket(
    state => {
      initial = state.rankings
    },
    patch => updates.push(patch),
    () => {},
    () => {},
  )
  await settle()
  c.setSpeed(300)
  c.toggle()
  tick(4999)
  assert.equal(updates.length, 24)
  const rows = r => [...r.rising, ...r.falling]
  for (const patch of updates) assert.deepEqual(rows(patch.rankings), rows(initial))
  tick(1)
  assert.notDeepEqual(rows(updates.at(-1).rankings), rows(initial))
  assert.equal(updates.filter(patch => patch.stocks?.[stock.symbol]).length, 5)
  c.toggle()
  const last = updates.at(-1)
  await c.seek(at('10:30'))
  assert.notDeepEqual(rows(updates.at(-1).rankings), rows(last.rankings))
  stop()
})

test('300 倍速从连续交易到收盘后，每次发布的沪深 300 净额都和同一份资金快照一致', async t => {
  const c = session(t)
  await c.seek(at('14:55'))
  const frames = []
  const shown = []
  const updates = new MarketUpdates(view => shown.push([Date.parse(view.generated_at), matchingHs300(view.funding, day)]))
  const sync = new MarketSyncEngine(view => {
    frames.push([matchingHs300(view.funding, day), view.index_funding.sh000300.main_net])
    updates.receive(view)
  })
  const stop = subscribeMarket(
    state => sync.snapshot(state),
    patch => sync.update(patch),
    () => {},
    () => {},
  )
  await settle()
  shown.length = 0
  const tick = mockClock(t)
  c.setSpeed(300)
  c.toggle()
  const net = []
  for (let i = 0; i < 6; i++) {
    tick(200)
    await settle()
    net.push(frames.at(-1)[0])
  }
  assert.deepEqual(shown, [
    [at('14:56'), net[0]],
    [at('14:57'), net[1]],
    [at('14:59'), net[3]],
    [at('15:00'), net[4]],
  ])
  c.toggle()
  stop()
  updates.cancel()
  assert.equal(c.now, at('15:01'))
  assert.ok(frames.length > net.length)
  for (const [shown, current] of frames) assert.equal(shown, current)
  assert.deepEqual(net, [net[0], net[1], net[1], net[1], net[4], net[4]])
  assert.notEqual(net[1], net[4])
})

test('快进和倍速都不在收盘集合竞价中推送证券、ETF 或榜单个股的新成交', async t => {
  const c = session(t)
  await c.seek(at('14:57'))
  const patches = [],
    quotes = [],
    frames = []
  const stop = subscribeMarket(
    () => {},
    patch => patches.push(patch),
    () => {},
    () => {},
  )
  const stopEtfs = watchEtfActivity(day, frame => frames.push(frame.rows[0].latest))
  const stream = c.transport.stream('/api/stock-quotes/events?symbols=sh600601')
  stream.onmessage = () => quotes.push(c.now)
  await settle()
  await c.seek(at('14:58:30'))
  const tick = mockClock(t)
  c.setSpeed(60)
  c.toggle()
  tick(1499)
  assert.ok(patches.length > 1 && patches.every(p => !p.stocks))
  assert.deepEqual(quotes, [at('14:57')])
  assert.deepEqual(frames, [236])
  tick(1)
  assert.deepEqual(quotes, [at('14:57'), at('15:00')])
  assert.deepEqual(frames, [236, 239])
  c.toggle()
  stream.close()
  stopEtfs()
  stop()
})

test('主线程忙时跳过过期的秒针帧，跨过的整分钟仍按顺序发出', async t => {
  const c = session(t)
  await c.seek(at('09:30'))
  const ticks = []
  const clocks = []
  c.subscribe(() => clocks.push(c.now))
  const stream = c.transport.stream('/api/stock-quotes/events?symbols=sh600601')
  await settle()
  stream.onmessage = () => ticks.push(c.now)
  mockClock(t)
  c.setSpeed(10)
  c.toggle()
  clocks.length = 0
  t.mock.timers.tick(850)
  assert.equal(c.displayTime, at('09:30:08'))
  assert.deepEqual(clocks, [at('09:30:08')])
  t.mock.timers.tick(12000)
  t.mock.timers.tick(1)
  assert.deepEqual(
    ticks.filter(t => t % 60000 === 0),
    [at('09:31'), at('09:32')],
  )
  c.toggle()
  stream.close()
})

test('300 倍速停帧一分钟后从下一交易分钟继续，不密集追赶后台时间', async t => {
  const c = session(t)
  await c.seek(at('09:30'))
  const tick = mockClock(t)
  const quotes = []
  const stream = c.transport.stream('/api/stock-quotes/events?symbols=' + stock.symbol)
  await settle()
  stream.onmessage = () => quotes.push(c.now)
  c.setSpeed(300)
  c.toggle()
  t.mock.timers.tick(60_000)
  tick(199)
  assert.deepEqual(quotes, [at('09:31')])
  tick(1)
  assert.deepEqual(quotes, [at('09:31'), at('09:32')])
  c.toggle()
  stream.close()
})

test('各档倍速运行中切换不叠加定时器，编辑时间时播放不会越过草稿', async t => {
  const c = session(t)
  await c.seek(at('09:30'))
  const tick = mockClock(t)
  assert.deepEqual(c.speeds, [1, 3, 10, 30, 60, 300])
  c.toggle()
  for (const speed of c.speeds) {
    const start = c.now
    c.setSpeed(speed)
    tick(1000)
    assert.equal(c.now - start, speed * 1000)
  }
  const previous = c.now
  c.editTime(true)
  tick(500)
  assert.equal(c.now, previous)
  c.editTime(false)
  tick(1000)
  assert.equal(c.now - previous, 300000)
  c.toggle()
  assert.match(diagnosticReport(), /已暂停 · 300×/)
  tick(1000)
  assert.equal(c.now - previous, 300000)
})

test('10 倍速下分钟内更新指数和证券报价，分时和 ETF 只在整分钟推进，换档不改变收盘价', async t => {
  const c = session(t)
  await c.seek(at('09:30'))
  const updates = []
  const stop = subscribeMarket(
    () => {},
    patch => updates.push(patch),
    () => {},
    () => {},
  )
  const ticks = []
  const stream = c.transport.stream('/api/stock-quotes/events?symbols=sh600601')
  stream.onmessage = event => ticks.push(JSON.parse(event.data)[0].price)
  const frames = []
  const stopEtf = watchEtfActivity(day, frame => frames.push(frame.rows[0].latest))
  await settle()
  const opening = c.quote('sh000001').price
  const tick = mockClock(t)
  c.setSpeed(10)
  c.toggle()
  tick(1000)
  assert.equal(updates.length, 3)
  assert.notEqual(updates[0].quotes.sh000001.price, opening)
  assert.notEqual(updates[1].quotes.sh000001.price, updates[0].quotes.sh000001.price)
  assert.equal(new Set(ticks).size, 4)
  assert.ok(updates.every(patch => !patch.charts && patch.breadth.movers))
  assert.deepEqual(frames, [-1])
  c.setSpeed(60)
  tick(1000)
  c.toggle()
  assert.equal(updates.filter(patch => patch.charts).length, 1)
  assert.deepEqual(frames, [-1, 0])
  const series = await fetchJson('/api/series?date=' + day + '&symbols=sh000001,sh600601')
  assert.equal(series.sh000001.points[0].price, opening)
  assert.equal(series.sh600601.points.length, 2)
  assert.equal(series.sh600601.points[1].price, 86.07)
  stop()
  stopEtf()
  stream.close()
})

test('模拟市场所有倍速、手动试听和配置提示都保留弹窗，不解锁或播放音频', async t => {
  const c = session(t)
  const play = t.mock.method(AudioPlayer.prototype, 'play', async () => {})
  const unlock = t.mock.method(AudioPlayer.prototype, 'unlock', () => {})
  const notices = []
  const scheduler = new AnnouncementScheduler([], { notices: items => notices.push(...items), history() {}, failure: assert.fail })
  const notice = { name: '上证指数', event: '日内新高', speech: '上证指数，日内新高' }
  scheduler.configure(true, 1)
  scheduler.unlock()
  for (const speed of c.speeds) {
    c.setSpeed(speed)
    scheduler.accept({ immediate: [{ at: c.now, notice }], candidates: [] })
  }
  scheduler.configure(false, 1)
  scheduler.publish([notice])
  scheduler.publish([{ ...notice, tag: '测试' }], { audible: true })
  scheduler.publish([notice], { audible: true, record: false })
  assert.equal(notices.length, c.speeds.length + 3)
  assert.equal(unlock.mock.callCount(), 0)
  assert.equal(play.mock.callCount(), 0)
  const history = readAlertHistory()
  assert.equal(history.length, c.speeds.length + 2)
  assert.equal(speechStatusView(history[0].status).text, '模拟市场静音')
  assert.equal(history[1].status, 'stopped')
  assert.ok(history.slice(2).every(row => row.status === 'simulation'))
  assert.equal((await c.transport.fetch('/api/speech', { method: 'POST' })).status, 404)
  scheduler.dispose()
})

test('300 倍速每秒发布五个交易分钟，静默记录报警且不请求语音', async t => {
  const c = session(t)
  await c.seek(at('09:30'))
  const requests = t.mock.method(globalThis, 'fetch')
  const scheduler = new AnnouncementScheduler([], { notices() {}, history() {}, failure: assert.fail })
  scheduler.configure(true, 1)
  const stream = c.transport.stream('/api/stock-quotes/events?symbols=sh600601')
  await settle()
  const minutes = []
  stream.onmessage = () => {
    minutes.push(marketNow())
    scheduler.publish([{ name: '上证指数', event: '日内新高', speech: '上证指数，日内新高' }])
  }
  const tick = mockClock(t)
  c.setSpeed(300)
  c.toggle()
  tick(1000)
  c.toggle()
  assert.deepEqual(minutes, ['09:31', '09:32', '09:33', '09:34', '09:35'].map(at))
  c.setSpeed(1)
  stream.onmessage = () => queueMicrotask(() => scheduler.publish([{ name: '上证指数', event: '日内新高' }]))
  await c.seek(at('09:36'))
  assert.deepEqual(
    readAlertHistory().map(row => row.status),
    Array(6).fill('simulation'),
  )
  assert.equal(requests.mock.callCount(), 0)
  scheduler.dispose()
  stream.close()
})

test('时钟可暂停，市场定时任务在快进中到期，真实计时不推进模拟行情', async t => {
  const c = session(t)
  const tick = mockClock(t)
  const calls = []
  afterMarketDelay(10000, () => calls.push(marketNow()))
  tick(5000)
  assert.equal(marketNow(), at('09:29:50'))
  c.toggle()
  tick(2000)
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
