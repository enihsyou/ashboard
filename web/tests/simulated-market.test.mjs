import assert from 'node:assert/strict'
import test from 'node:test'
import { AlertBook } from '../src/alerts/alert-book.ts'
import { AlertEngine } from '../src/alerts/alert-engine.ts'
import { indexActivity, orderBubbles } from '../src/charts/index-orders.ts'
import { etfOverlay } from '../src/etf/etf.ts'
import { mainlandIndexes } from '../src/market/index-catalog.ts'
import { matchingHs300 } from '../src/market/funding.ts'
import { projectMarket } from '../src/market/market-sync.ts'
import { forecastTurnover, turnoverByTime } from '../src/market/turnover.ts'
import { SimulatedMarket } from '../src/simulation/simulated-market.ts'
import { previewIntraday } from '../src/simulation/intraday.ts'

const day = '2026-12-14'
const at = time => Date.parse(day + 'T' + time + '+08:00')
const stock = { kind: 'stock', symbol: 'sh600601', name: '方正科技' }
const etf = { kind: 'etf', symbol: 'sh510300', name: '沪深300ETF' }
const catalog = [
  stock,
  etf,
  ...Array.from({ length: 64 }, (_, i) => ({ kind: 'stock', symbol: 'sz' + String(i + 1).padStart(6, '0'), name: '股票' + i })),
]
const create = () => new SimulatedMarket(day, catalog)

test('指数和涨跌家数随报价更新图尾，报警读到的分时不变，休市和竞价时不多画一点', () => {
  const market = create()
  const symbols = ['sh000001', 'HZ5017', 'breadth']
  function preview(time) {
    market.advanceTo(at(time), undefined, 'random')
    market.sampleQuotes(undefined, 'random')
    const lines = Object.fromEntries(symbols.map(key => [key, market.series(key, day)]))
    const live = projectMarket(market.snapshot(), lines)
    const display = previewIntraday(live)
    return { live, display }
  }
  const { live, display } = preview('10:00:03')
  for (const symbol of symbols.slice(0, 2)) {
    const quote = display.quotes[symbol]
    assert.equal(quote.points.at(-1).time, '10:01')
    assert.equal(quote.points.at(-1).price, quote.price)
    assert.equal(live.quotes[symbol].points.at(-1).time, '10:00')
    assert.equal(quote.points.at(-1).amount, undefined)
  }
  assert.deepEqual(display.breadth.points.at(-1).movers, live.breadth.movers)
  assert.equal(live.breadth.points.at(-1).time, '10:00')
  const next = preview('10:00:06').display
  assert.notEqual(next.quotes.sh000001.points.at(-1).price, display.quotes.sh000001.price)
  assert.equal(preview('10:01').display.quotes.sh000001.points.length, next.quotes.sh000001.points.length)
  for (const time of ['11:30:30', '14:59:30']) {
    const { live, display } = preview(time)
    assert.equal(display.quotes.sh000001, live.quotes.sh000001)
    assert.equal(display.breadth, live.breadth)
    assert.equal(display.quotes.HZ5017.points.length, live.quotes.HZ5017.points.length + 1)
  }
})

test('全市场方向只改变倾向，持续半天仍有反向个股和家数回摆', () => {
  for (const direction of ['up', 'down']) {
    const market = create()
    market.advanceTo(at('11:30'), undefined, direction)
    const rows = market.series('breadth', day).points.map(p => p.movers[direction])
    assert.ok(rows.at(-1) > (catalog.length - 1) / 2)
    assert.ok(rows.at(-1) < catalog.length - 1)
    assert.ok(rows.some((count, i) => i && count < rows[i - 1]))
  }
})

test('收盘集合竞价期间内地停在最后一次连续成交，港股照常走，收盘一次补齐空分钟和撮合价', () => {
  const market = create()
  const points = symbol => market.series(symbol, day).points
  const go = time => {
    market.advanceTo(at(time), undefined, 'random')
    market.sampleQuotes(undefined, 'random')
  }
  go('14:57')
  const before = market.snapshot()
  const symbols = ['sh000001', stock.symbol, etf.symbol]
  const prices = symbols.map(symbol => market.quote(symbol).price)
  const activity = market.etfs()
  for (const time of ['14:57:20', '14:58', '14:59:59']) {
    go(time)
    assert.deepEqual(
      symbols.map(symbol => market.quote(symbol).price),
      prices,
    )
    assert.notEqual(market.quote('HZ5017').price, before.quotes.HZ5017.price)
    assert.deepEqual(market.etfs(), activity)
    assert.deepEqual(market.snapshot().anomalies.items, before.anomalies.items)
    for (const key of ['sh000001', 'breadth', 'funding', 'turnover']) assert.equal(points(key).at(-1).time, '14:57')
  }
  go('15:00')
  assert.equal(market.snapshot().phase, 'closed')
  assert.notEqual(market.quote('sh000001').price, prices[0])
  for (const [i, key] of symbols.entries()) {
    const bars = points(key)
    assert.deepEqual(
      bars.slice(-3, -1).map(p => [p.price, p.amount]),
      [
        [prices[i], 0],
        [prices[i], 0],
      ],
    )
    assert.equal(bars.at(-1).price, market.quote(key).price)
    assert.ok(bars.at(-1).amount > 0)
    if (i)
      assert.equal(
        bars.reduce((sum, p) => sum + (p.amount ?? 0), 0),
        market.quote(key).amount,
      )
  }
  assert.deepEqual(
    points('turnover')
      .slice(-3, -1)
      .map(p => p.minute),
    [0, 0],
  )
  assert.deepEqual(points('funding').at(-2).market, before.funding.current)
  assert.deepEqual(points('breadth').at(-2).movers, before.breadth.movers)
})

test('全市场取 500 只股票，涨跌家数有明显起伏，涨跌分布与样本逐只相符', () => {
  const stocks = Array.from({ length: 6000 }, (_, i) => ({ ...stock, symbol: 'sh' + (600000 + i) }))
  const sample = stocks.filter((_, i) => i % 12 === 0)
  const market = new SimulatedMarket(day, stocks)
  market.advanceTo(at('14:57'), undefined, 'random')
  const rising = market
    .series('breadth', day)
    .points.slice(30)
    .map(p => p.movers.up)
  assert.ok(Math.max(...rising) - Math.min(...rising) > sample.length * 0.1)
  const quotes = sample.map(item => market.quote(item.symbol))
  assert.equal(
    market.distribution().bins.reduce((sum, bin) => sum + bin.count, 0),
    500,
  )
  assert.equal(rising.at(-1), quotes.filter(q => q.price > q.previous_close).length)
  assert.equal(
    rising.at(-1),
    market
      .distribution()
      .bins.filter(b => b.direction === 'up')
      .reduce((n, b) => n + b.count, 0),
  )
})

test('优先取自选和报警标的，临时点开的样本外股票和 ETF 能补齐走势和改价，不改变统计范围', () => {
  const stocks = Array.from({ length: 1000 }, (_, i) => ({ ...stock, symbol: 'sh' + (600000 + i) }))
  const outside = stocks.at(-1)
  const other = { ...etf, symbol: 'sz159915' }
  const market = new SimulatedMarket(day, [...stocks, etf, other], new Set([stock.symbol]))
  const reference = new SimulatedMarket(day, [outside, etf, other])
  reference.quote(other.symbol)
  for (const m of [market, reference]) {
    m.advanceTo(at('10:00'), undefined, 'up')
    m.advanceTo(at('14:00:30'), undefined, 'down')
    m.sampleQuotes(undefined, 'down')
  }
  const counts = market.distribution()
  for (const { symbol } of [outside, other]) {
    assert.deepEqual(market.quote(symbol), reference.quote(symbol))
    assert.deepEqual(market.series(symbol, day), reference.series(symbol, day))
    market.setPrice(symbol, 200)
    assert.equal(market.quote(symbol).price, 200)
  }
  assert.deepEqual(market.distribution(), counts)
  market.setPrice(stock.symbol, 200)
  assert.equal(market.snapshot().rankings.rising[0].symbol, stock.symbol)
})

test('上证指数模拟新高只在本机规则开启时触发，停用或删除后不再触发', () => {
  const market = create()
  const engine = new AlertEngine()
  const target = { kind: 'index', symbol: 'sh000001', name: '上证指数' }
  const high = { id: 'high', kind: 'newHigh', target, enabled: true, threshold: 0, minutes: 1 }
  function observe(time, price, rules) {
    market.advanceTo(at(time), target.symbol, 'up')
    market.setPrice(target.symbol, price)
    const snapshot = projectMarket(market.snapshot(), { [target.symbol]: market.series(target.symbol, day) })
    const result = engine.evaluate(new AlertBook(rules, []), snapshot, { now: market.now })
    return [...result.immediate, ...result.candidates].map(item => item.notice.event)
  }
  assert.deepEqual(observe('09:40', 10000, []), [])
  assert.deepEqual(observe('09:42', 10100, []), [])
  assert.deepEqual(observe('09:44', 10200, [high]), [])
  assert.match(observe('09:46', 10300, [high])[0], /^日内新高/)
  assert.deepEqual(observe('09:48', 10400, [{ ...high, enabled: false }]), [])
  assert.deepEqual(observe('09:50', 10500, []), [])
})

test('模拟器遵守各市场时段，内地开盘点没有成交额，240 个分钟和上日对照分别对齐', () => {
  const market = create()
  const points = (symbol, date = day) => market.series(symbol, date).points
  const go = time => market.advanceTo(at(time), undefined, 'random')
  go('09:29:50')
  const before = market.snapshot()
  assert.equal(before.phase, 'preopen')
  assert.equal(before.previous_trade_date, '2026-12-11')
  assert.equal(points('sh000001').length, 0)
  assert.equal(points('N225').at(-1).time, '09:29')
  assert.equal(market.series('N225', day).kind, 'overseas')
  go('09:30')
  assert.equal(market.snapshot().phase, 'open')
  for (const symbol of ['sh000001', stock.symbol]) {
    const [open] = points(symbol)
    assert.deepEqual(open, { time: '09:30', price: open.price, high: open.price, low: open.price })
  }
  assert.equal(points('turnover').length, 0)
  assert.equal(market.series(etf.symbol, day).opening.time, '09:30')
  const previous = points('turnover', before.previous_trade_date)
  assert.equal(previous.length, 240)
  go('11:30')
  const lunch = market.snapshot()
  assert.equal(lunch.phase, 'break')
  const comparison = turnoverByTime(points('turnover'), previous)
  assert.ok(forecastTurnover('break', comparison.get('11:30'), comparison).total > comparison.get('11:30').today)
  go('12:59')
  assert.equal(points('sh000001').at(-1).time, '11:30')
  assert.equal(points('HZ5017').at(-1).time, '12:00')
  assert.equal(points('N225').at(-1).time, '12:59')
  go('15:00')
  const state = market.snapshot()
  assert.equal(state.phase, 'closed')
  assert.equal(state.quotes.HZ5017.feed.state, 'live')
  assert.equal(state.quotes.sh000001.feed.state, 'closed')
  assert.ok(Number.isFinite(state.index_funding.sh000001.main_net))
  assert.equal(points('sh000001').length, 241)
  assert.ok(Number.isFinite(points('sh000001').at(-1).leading_value))
  const bars = points('turnover')
  assert.deepEqual(
    bars.map(bar => bar.time),
    previous.map(bar => bar.time),
  )
  assert.deepEqual(
    bars.slice(119, 121).map(bar => bar.time),
    ['11:30', '13:01'],
  )
  assert.equal(bars[120].minute_change, null)
  assert.equal(
    bars.at(-1).total,
    bars.reduce((sum, bar) => sum + bar.minute, 0),
  )
  assert.deepEqual(points('funding').at(-1).market, state.funding.current)
  const indexTotal = points('sh000001').reduce((sum, point) => sum + (point.amount ?? 0), 0)
  assert.ok(Math.abs(indexTotal - points('funding').at(-1).index_orders.sh000001.amount) < 0.01)
  go('16:00')
  assert.equal(points('HZ5017').at(-1).time, '16:00')
  assert.deepEqual(points('turnover'), bars)
})

test('相同种子下，一步快进和多次推进完全一致，查看详情不影响后续行情', () => {
  const fast = create(),
    slow = create()
  fast.advanceTo(at('14:57'), 'sh000001', 'up')
  for (const time of ['09:30', '10:00:23.001', '11:29', '12:00', '13:30', '14:57']) {
    slow.advanceTo(at(time), 'sh000001', 'up')
    slow.snapshot()
    slow.candles(stock.symbol, 20)
    slow.series(stock.symbol, day)
    slow.distribution()
  }
  assert.deepEqual(slow.snapshot(), fast.snapshot())
  assert.deepEqual(slow.etfs(), fast.etfs())
  const random = create()
  random.advanceTo(at('14:57'), undefined, 'random')
  assert.deepEqual(fast.series(stock.symbol, day), random.series(stock.symbol, day))
  assert.ok(fast.quote('sh000001').price > random.quote('sh000001').price)
  const line = fast.series('sh000001', day).points
  assert.ok(line.some((p, i) => i && p.price < line[i - 1].price))
  const candles = fast.candles(stock.symbol, 20)
  assert.deepEqual(candles.slice(-5), fast.candles(stock.symbol, 5))
  assert.equal(candles.at(-1).close, fast.quote(stock.symbol).previous_close)
})

test('午休按各市场时段报价，分钟内的现价不影响已完成的分时和后续随机序列', () => {
  const market = create()
  const fast = create()
  function sample(time) {
    market.advanceTo(at(time), undefined, 'random')
    market.sampleQuotes(undefined, 'random')
  }
  sample('11:30')
  const lunch = market.quote(stock.symbol)
  const hongKong = market.quote('HZ5017')
  const counts = market.series('breadth', day)
  sample('11:30:30')
  assert.equal(market.quote(stock.symbol).price, lunch.price)
  assert.notEqual(market.quote('HZ5017').price, hongKong.price)
  sample('13:00:30')
  assert.notEqual(market.quote(stock.symbol).price, lunch.price)
  assert.deepEqual(market.series('breadth', day), counts)
  assert.equal(market.series(stock.symbol, day).points.at(-1).price, lunch.price)
  sample('13:02')
  fast.advanceTo(at('13:02'), undefined, 'random')
  assert.deepEqual(market.snapshot(), fast.snapshot())
  assert.deepEqual(market.series(stock.symbol, day), fast.series(stock.symbol, day))
})

test('分钟内改价只改变预览和后续走势，保留已结算的价格和家数', () => {
  const market = create()
  const symbols = ['sh000001', 'HZ5017', stock.symbol, etf.symbol, 'breadth']
  const series = () => Object.fromEntries(symbols.map(key => [key, market.series(key, day)]))
  market.advanceTo(at('10:00:30'), undefined, 'random')
  const before = series()
  for (const symbol of symbols.slice(0, -1)) market.setPrice(symbol, 200)
  const preview = previewIntraday(projectMarket(market.snapshot(), series()))
  assert.deepEqual(series(), before)
  assert.equal(preview.quotes.sh000001.points.at(-1).time, '10:01')
  assert.equal(preview.quotes.sh000001.points.at(-1).price, 200)
  assert.equal(preview.breadth.points.at(-1).time, '10:01')
  market.advanceTo(at('10:00:45'), undefined, 'random')
  market.sampleQuotes(undefined, 'random')
  for (const symbol of symbols.slice(0, -1)) assert.ok(Math.abs(market.quote(symbol).price - 200) < 1)
  market.advanceTo(at('10:01'), undefined, 'random')
  for (const symbol of symbols.slice(0, -1)) assert.ok(Math.abs(market.series(symbol, day).points.at(-1).price - 200) < 1)
  assert.equal(market.series('breadth', day).points.at(-1).time, '10:01')
})

test('整分钟改价走正式上穿规则，修订末点、涨跌家数和涨速榜，不增加分钟数量', () => {
  const market = create()
  const engine = new AlertEngine()
  const book = new AlertBook([{ id: 'cross', kind: 'above', target: stock, enabled: true, threshold: 10, minutes: 1 }], [])
  function edit(time, price) {
    market.advanceTo(at(time), undefined, 'random')
    market.setPrice(stock.symbol, price)
    const snapshot = projectMarket(market.snapshot())
    const quote = market.quote(stock.symbol)
    return engine.evaluate(book, snapshot, { now: market.now, quotes: [quote] }).immediate
  }
  assert.equal(edit('10:00:00', 9.8).length, 0)
  assert.equal(edit('10:00:00', 10.01).length, 1)
  const points = market.series(stock.symbol, day).points
  assert.equal(points.length, 31)
  assert.equal(points.at(-1).price, 10.01)
  market.setPrice(stock.symbol, market.quote(stock.symbol).previous_close * 2)
  const { breadth, rankings, stocks } = market.snapshot()
  assert.equal(rankings.rising[0].symbol, stock.symbol)
  assert.deepEqual(stocks[stock.symbol], market.quote(stock.symbol))
  const { bins } = market.distribution()
  assert.equal(
    bins.reduce((n, b) => n + b.count, 0),
    catalog.length - 1,
  )
  for (const side of ['up', 'down']) {
    assert.equal(
      bins.filter(b => b.direction === side).reduce((n, b) => n + b.count, 0),
      breadth.movers[side],
    )
  }
  assert.deepEqual(market.series('breadth', day).points.at(-1).movers, breadth.movers)
  market.setPrice(etf.symbol, 1.234)
  assert.equal(market.quote(etf.symbol).price, 1.234)
})

test('实盘仍须等到同一分钟、同一版主力净额的分时才显示沪深 300', () => {
  const market = create()
  market.advanceTo(at('10:00'), undefined, 'random')
  const state = { ...market.snapshot(), source: 'live' }
  const funding = market.series('funding', day)
  const read = () => matchingHs300(projectMarket(state, { funding }).funding, day)
  const last = funding.points.at(-1)
  assert.equal(read(), last.hs300_net)
  funding.points = [{ ...last, market: { ...last.market, main_net: last.market.main_net + 1 } }]
  assert.equal(read(), undefined)
  funding.points = [{ ...last, time: '09:59' }]
  assert.equal(read(), undefined)
})

test('模拟日各主图只有少量大单放量气泡', () => {
  const market = create()
  market.advanceTo(at('15:00'), undefined, 'random')
  const flows = market.series('funding', day).points
  const frame = { top: 0, bottom: 200, x: i => i, y: price => price }
  for (const { symbol } of mainlandIndexes) {
    const bubbles = orderBubbles(indexActivity(flows, symbol), market.series(symbol, day).points, frame)
    assert.ok(bubbles.length > 0 && bubbles.length <= 6, symbol + ' ' + bubbles.length)
  }
})

test('模拟日有个股异动、开板潮和少量单 ETF 放量，真实报警引擎能识别', () => {
  const market = create()
  const engine = new AlertEngine()
  const waves = [],
    notices = []
  for (let now = at('09:30'); now <= at('15:00'); now += 60000) {
    market.advanceTo(now, undefined, 'random')
    if (market.wave()) waves.push(engine.evaluateWave(market.wave(), day, now))
    const { rows, surges } = market.etfs()
    notices.push(...engine.evaluateEtfs(etfOverlay(day, rows, surges), day, now))
  }
  assert.ok(waves.length && waves.every(Boolean))
  const state = market.snapshot()
  assert.ok(state.anomalies.items.length)
  for (const item of state.anomalies.items) assert.equal(state.stocks[item.symbol].kind, 'stock')
  const { rows } = market.etfs()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].latest, 239)
  assert.ok(notices.length && notices.length <= 2)
  assert.ok(rows[0].hits.length <= 2)
  const line = market.series(etf.symbol, day)
  assert.equal(
    line.points.reduce((sum, point) => sum + point.amount, 0),
    market.quote(etf.symbol).amount,
  )
  for (const hit of rows[0].hits) assert.equal(line.points[hit.index].amount, hit.amount)
})
