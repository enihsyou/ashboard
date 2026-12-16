import assert from 'node:assert/strict'
import test from 'node:test'
import { stockSeries, loadQuotes } from '../src/stock-series.ts'

const day = '2026-12-16'
const symbol = 'sh600000'
const chart = { kind: 'price', symbol, trade_date: day, cursor: 'first', points: [{ time: '10:00', price: 10 }] }
const quote = (time, price) => ({ symbol, price, previous_close: 9, feed: { as_of: day + 'T' + time + '+08:00' } })
const flush = () => new Promise(resolve => setImmediate(resolve))

function setup(t, responses) {
  globalThis.window = globalThis
  t.after(() => { delete globalThis.window })
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse(day + 'T10:00:00+08:00') })
  stockSeries('2026-12-15', symbol)
  const urls = []
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url)
    const response = responses.shift()
    return response ? Response.json(response) : new Response(null, { status: 503 })
  })
  return { series: stockSeries(day, symbol), urls }
}

test('subscribers share pending and completed data, refresh once and stop when hidden', async t => {
  const { series, urls } = setup(t, [chart, { ...chart, points: [{ time: '10:01', price: 12 }] }])
  const rows = []
  const leave = series.subscribe(true, view => rows.push(view))
  assert.deepEqual(await stockSeries(day, symbol).read(), chart.points)
  t.mock.timers.tick(20000)
  const pip = []
  const stop = series.subscribe(true, view => pip.push(view))
  assert.equal(pip[0], rows.at(-1))
  assert.equal(urls.length, 1)
  t.mock.timers.tick(10000)
  await flush()
  assert.equal(urls.length, 2)
  assert.equal(pip.at(-1), rows.at(-1))
  assert.equal(pip.at(-1).points[0].price, 12)
  stop()
  leave()
  t.mock.timers.tick(90000)
  assert.equal(urls.length, 2)
  assert.equal(stockSeries(day, symbol).view.points[0].price, 12)
  assert.equal(stockSeries('2026-12-17', symbol).view.points.length, 0)
})

test('minute transitions coalesce, keep provisional prices on failure and correct the official cursor tail', async t => {
  const { series, urls } = setup(t, [chart, null, {
    ...chart, replace_from: 0, cursor: 'next', points: [{ time: '10:00', price: 10.1 }, { time: '10:01', price: 10.3 }],
  }])
  const stop = series.subscribe(true, () => {})
  await flush()
  series.receive(quote('09:59:58', 10.05))
  assert.deepEqual(series.view.points.map(p => p.price), [10.05])
  series.receive(quote('10:00:01', 10.2))
  series.receive(quote('10:00:04', 10.4))
  t.mock.timers.tick(4999)
  assert.equal(urls.length, 1)
  t.mock.timers.tick(1)
  await flush()
  assert.equal(urls.length, 2)
  assert.deepEqual(series.view.points.map(p => p.price), [10.05, 10.4])
  series.receive(quote('10:00:09', 10.5))
  t.mock.timers.tick(6000)
  assert.equal(urls.length, 2)
  series.receive(quote('10:01:02', 11))
  assert.deepEqual(series.view.points.map(p => p.time), ['10:00', '10:01', '10:02'])
  t.mock.timers.tick(0)
  await flush()
  assert.equal(urls.length, 3)
  assert.equal(urls[1], urls[2])
  assert.match(urls[2], /cursor=first$/)
  assert.deepEqual(series.view.points.map(p => p.price), [10.1, 10.3, 11])
  assert.deepEqual((await series.read()).map(p => p.price), [10.1, 10.3])
  stop()
})

test('fresh snapshots are shared and lunch quotes do not create trading minutes', async t => {
  const { series, urls } = setup(t, [])
  series.receive(quote('10:00:00', 10))
  await loadQuotes(day, [symbol])
  assert.equal(urls.length, 0)
  series.receive(quote('11:29:57', 11))
  series.receive(quote('12:15:00', 11))
  series.receive(quote('13:00:01', 12))
  series.receive(quote('11:29:58', 8))
  assert.deepEqual(series.view.points.map(p => p.time), ['10:01', '11:30', '13:01'])
  assert.equal(series.view.quote.price, 12)
  assert.equal(urls.length, 0)
})

test('batch snapshots skip fresh symbols and an older response cannot overwrite a push', async t => {
  const { series, urls } = setup(t, [[quote('09:59:55', 11)]])
  series.receive(quote('09:58:00', 10))
  const request = loadQuotes(day, [symbol])
  await loadQuotes(day, [symbol])
  series.receive(quote('10:00:01', 12))
  await request
  assert.deepEqual(urls, ['/api/stock-quotes?symbols=' + symbol])
  assert.equal(series.view.quote.price, 12)
})
