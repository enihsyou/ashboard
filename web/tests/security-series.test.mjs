import assert from 'node:assert/strict'
import test from 'node:test'
import { AlertBook } from '../src/alerts/alert-book.ts'
import { subscriptionPlan } from '../src/market/subscription-plan.ts'
import { AlertSources } from '../src/alerts/alert-sources.ts'
import {
  subscribeChart,
  finishSecuritySession,
  securitySeries,
  loadQuotes,
  subscribeAlertPlan,
  subscribeView,
  fetchAnomalyPage,
  receiveSecurityQuotes,
  replayStockQuotes,
} from '../src/securities/security-series.ts'

const day = '2026-12-16'
const symbol = 'sh600000'
const chart = { kind: 'price', symbol, trade_date: day, cursor: 'first', points: [{ time: '10:00', price: 10 }] }
const quote = (time, price) => ({ symbol, kind: 'stock', price, previous_close: 9, feed: { as_of: day + 'T' + time + '+08:00' } })
const flush = () => new Promise(resolve => setImmediate(resolve))

function setup(t, responses, code = symbol) {
  globalThis.window = globalThis
  t.after(() => {
    delete globalThis.window
  })
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse(day + 'T10:00:00+08:00') })
  t.mock.method(performance, 'now', () => Date.now())
  securitySeries('2026-12-15', symbol)
  const urls = []
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url)
    const response = responses.shift()
    return response
      ? Response.json(url.startsWith('/api/series?') ? { [response.symbol]: response } : response)
      : new Response(null, { status: 503 })
  })
  return { series: securitySeries(day, code), urls }
}

test('subscribers share pending and completed data, refresh once and stop when hidden', async t => {
  const { series, urls } = setup(t, [chart, { ...chart, points: [{ time: '10:01', price: 12 }] }])
  const rows = []
  const leave = series.subscribe('live', view => rows.push(view))
  assert.deepEqual(await securitySeries(day, symbol).read(), chart.points)
  t.mock.timers.tick(20000)
  const pip = []
  const stop = series.subscribe('live', view => pip.push(view))
  assert.equal(pip[0], rows.at(-1))
  assert.equal(urls.length, 1)
  t.mock.timers.tick(90000)
  await flush()
  assert.equal(urls.length, 1)
  series.receive(quote('10:00:55', 12))
  series.receive(quote('10:01:01', 12))
  t.mock.timers.tick(0)
  await flush()
  assert.equal(urls.length, 2)
  assert.equal(pip.at(-1), rows.at(-1))
  assert.equal(pip.at(-1).points[0].price, 12)
  stop()
  leave()
  t.mock.timers.tick(90000)
  assert.equal(urls.length, 2)
  assert.equal(securitySeries(day, symbol).view.points[0].price, 12)
  assert.equal(securitySeries('2026-12-17', symbol).view.points.length, 0)
})

test('minute transitions coalesce, keep provisional prices on failure and correct the official cursor tail', async t => {
  const { series, urls } = setup(t, [
    chart,
    null,
    {
      ...chart,
      replace_from: 0,
      cursor: 'next',
      points: [
        { time: '10:00', price: 10.1 },
        { time: '10:01', price: 10.3, high: 10.5, low: 10.2 },
      ],
    },
  ])
  const stop = series.subscribe('live', () => {})
  await flush()
  series.receive(quote('09:59:58', 10.05))
  assert.deepEqual(
    series.view.points.map(p => p.price),
    [10.05],
  )
  series.receive(quote('10:00:01', 10.2))
  series.receive(quote('10:00:04', 10.4))
  t.mock.timers.tick(4999)
  assert.equal(urls.length, 1)
  t.mock.timers.tick(1)
  await flush()
  assert.equal(urls.length, 2)
  assert.deepEqual(
    series.view.points.map(p => p.price),
    [10.05, 10.4],
  )
  assert.equal(series.view.points[0].low, 10)
  assert.equal(series.view.points[1].low, 10.2)
  assert.equal(series.view.points[1].high, 10.4)
  series.receive(quote('10:00:09', 10.5))
  series.receive(quote('10:00:12', 10.3))
  assert.equal(series.view.points[1].price, 10.3)
  assert.equal(series.view.points[1].high, 10.5)
  t.mock.timers.tick(6000)
  assert.equal(urls.length, 2)
  series.receive(quote('10:01:02', 11))
  assert.deepEqual(
    series.view.points.map(p => p.time),
    ['10:00', '10:01', '10:02'],
  )
  t.mock.timers.tick(0)
  await flush()
  assert.equal(urls.length, 3)
  assert.equal(urls[1], urls[2])
  assert.match(urls[2], /cursors=first$/)
  assert.deepEqual(
    series.view.points.map(p => p.price),
    [10.1, 10.3, 11],
  )
  assert.equal(series.view.points[1].high, 10.5)
  assert.deepEqual(
    (await series.read()).map(p => p.price),
    [10.1, 10.3],
  )
  stop()
})

test('quotes update the price immediately but the first chart frame includes history', async t => {
  const { series } = setup(t, [chart])
  series.receive(quote('10:00:00', 11))
  const frames = []
  const stop = series.subscribe('live', view => frames.push(view.points.map(p => p.price)))
  series.receive(quote('10:00:03', 12))
  assert.equal(series.view.quote.price, 12)
  assert.deepEqual(frames, [[], []])
  await flush()
  assert.deepEqual(frames.at(-1), [10, 12])
  stop()
})

test('fresh snapshots are shared and lunch quotes do not create trading minutes', async t => {
  const { series, urls } = setup(t, [chart])
  series.receive(quote('10:00:00', 10))
  await loadQuotes(day, [symbol])
  assert.equal(urls.length, 0)
  series.receive(quote('11:29:57', 11))
  series.receive(quote('12:15:00', 11))
  series.receive(quote('13:00:01', 12))
  series.receive(quote('11:29:58', 8))
  assert.equal(series.view.quote.price, 12)
  assert.equal(urls.length, 0)
  await series.read()
  assert.deepEqual(
    series.view.points.map(p => p.time),
    ['10:00', '10:01', '11:30', '13:01'],
  )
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

test('alerts and PiP share one stream and alerts continue after PiP closes without loading charts', async t => {
  const { series, urls } = setup(t, [])
  const streams = []
  const original = globalThis.EventSource
  globalThis.EventSource = class extends EventTarget {
    constructor(url) {
      super()
      this.url = url
      streams.push(this)
    }
    close() {
      this.closed = true
    }
    send(...quotes) {
      this.onmessage({ data: JSON.stringify(quotes) })
    }
  }
  t.after(() => {
    globalThis.EventSource = original
  })
  const prices = []
  const target = { symbol, name: '浦发银行', kind: 'stock' }
  const plan = subscriptionPlan(new AlertBook([{ id: 'a', kind: 'above', target, threshold: 10, minutes: 1, enabled: true }], []))
  const stopAlerts = subscribeAlertPlan(day, plan, () => prices.push(series.liveQuote.price))
  const stopPip = subscribeView(day, { source: 'pip', symbols: ['sz000001', symbol], visible: [] })
  await flush()
  assert.equal(streams.length, 1)
  const [both] = streams
  assert.equal(both.url, '/api/stock-quotes/events?symbols=sh600000,sz000001')
  both.send({ ...quote('10:00:00', 6), symbol: 'sz000001' })
  assert.deepEqual(prices, [])
  both.send(quote('10:00:01', 11), { ...quote('10:00:01', 7), symbol: 'sz000001' })
  assert.equal(series.view.quote.price, 11)
  const stopExtra = subscribeView(day, { source: 'pip', symbols: [symbol], visible: [] })
  await flush()
  assert.equal(streams.length, 1)
  stopExtra()
  stopPip()
  await flush()
  assert.equal(both.closed, true)
  assert.equal(streams.length, 2)
  const alerts = streams[1]
  assert.equal(alerts.url, '/api/stock-quotes/events?symbols=' + symbol)
  both.send(quote('10:00:04', 88))
  alerts.send(quote('10:00:04', 11))
  alerts.send(quote('10:00:07', 12))
  assert.deepEqual(prices, [11, 11, 12])
  assert.deepEqual(urls, [])
  stopAlerts()
  await flush()
  assert.equal(alerts.closed, true)
  assert.equal(series.view.quote.price, 12)
  assert.equal(series.liveQuote, undefined)
  const resume = subscribeView(day, { source: 'pip', symbols: [symbol], visible: [] })
  await flush()
  assert.equal(series.liveQuote, undefined)
  streams.at(-1).send(quote('10:00:10', 13))
  assert.equal(series.liveQuote.price, 13)
  resume()
  await flush()
})

test('a visible ranking without chart metadata shares a dated request and keeps the newer price', async t => {
  const { series, urls } = setup(t, [chart])
  const views = []
  series.receive(quote('10:00:03', 12), true)
  const ranked = { ...quote('09:59:59', 10), amount: 500, turnover_pct: 2 }
  series.receive(ranked)
  const stop = series.subscribe('live', view => views.push(view))
  assert.deepEqual(views.at(-1).points, [])
  const leave = series.subscribe('once', () => {})
  await flush()
  leave()
  assert.equal(views.at(-1).quote.price, 12)
  assert.deepEqual(
    views.at(-1).points.map(p => p.price),
    [10, 12],
  )
  assert.deepEqual(await series.read(), chart.points)
  assert.deepEqual(urls, [`/api/series?date=${day}&symbols=${symbol}`])
  series.receive({ ...quote('10:00:05', 13), amount: 600, turnover_pct: 3 })
  assert.equal(series.liveQuote.price, 12)
  assert.equal(series.receive(quote('10:00:04', 12.5), true), true)
  assert.equal(series.liveQuote.price, 12.5)
  assert.equal(series.view.quote.price, 13)
  series.receive(quote('10:00:06', 14), true)
  assert.equal(series.liveQuote.price, 14)
  assert.equal(views.at(-1).quote.amount, 600)
  assert.equal(views.at(-1).quote.turnover_pct, 3)
  assert.deepEqual(
    views.at(-1).points.map(p => p.price),
    [10, 14],
  )
  stop()
})

test('public and paged quotes share display data without creating alert ticks or changing the session', async t => {
  const snapshot = { trade_date: day, stocks: { [symbol]: quote('10:00:01', 10) } }
  const page = { anomalies: { trade_date: day }, stock_quotes: { [symbol]: quote('10:00:02', 11) } }
  const { series } = setup(t, [page, chart, page])
  receiveSecurityQuotes(day, snapshot.stocks)
  assert.equal(series.view.quote.price, 10)
  await fetchAnomalyPage(day, '1,2')
  assert.equal(series.view.quote.price, 11)
  assert.equal(series.liveQuote, undefined)
  await series.read()
  assert.deepEqual(replayStockQuotes(snapshot)[symbol].points, chart.points)
  const pending = fetchAnomalyPage(day, '2,3')
  const next = securitySeries('2026-12-17', symbol)
  await assert.rejects(pending, /session/)
  assert.equal(securitySeries('2026-12-17', symbol), next)
  assert.equal(next.view.quote, undefined)
})

test('idle rows only refresh on stale re-entry and cancel pending minute work when hidden', async t => {
  const { series, urls } = setup(t, [chart, chart])
  const leave = series.subscribe('live', () => {})
  await flush()
  series.receive(quote('10:00:01', 10))
  series.receive(quote('10:01:02', 10))
  leave()
  t.mock.timers.tick(120000)
  assert.equal(urls.length, 1)
  const stop = series.subscribe('live', () => {})
  await flush()
  assert.equal(urls.length, 2)
  t.mock.timers.tick(120000)
  assert.equal(urls.length, 2)
  stop()
})

test('first load retries until successful and then stops polling', async t => {
  const { series, urls } = setup(t, [null, chart])
  const stop = series.subscribe('live', () => {})
  await flush()
  assert.equal(series.view.state, 'failed')
  t.mock.timers.tick(30000)
  await flush()
  assert.equal(series.view.state, 'ready')
  t.mock.timers.tick(90000)
  assert.equal(urls.length, 2)
  stop()
})

test('session end corrects the last bar once after live subscriptions detach', async t => {
  const { series, urls } = setup(t, [chart, chart, chart])
  const passive = securitySeries(day, 'sz000001').subscribe('passive', () => {})
  for (const time of ['11:29:59', '14:59:59']) {
    const stop = series.subscribe('live', () => {})
    await flush()
    series.receive(quote(time, 12))
    finishSecuritySession(day)
    stop()
    const leave = series.subscribe('once', () => {})
    t.mock.timers.tick(5000)
    await flush()
    leave()
  }
  passive()
  assert.equal(urls.length, 3)
  assert.ok(urls.slice(1).every(url => url.endsWith('cursors=first')))
})

test('a first quote after a gap backfills missing bars without waiting for another tick', async t => {
  const { series, urls } = setup(t, [chart, chart])
  const stop = series.subscribe('live', () => {})
  await flush()
  t.mock.timers.tick(180000)
  assert.equal(urls.length, 1)
  series.receive(quote('10:03:01', 11))
  t.mock.timers.tick(0)
  await flush()
  assert.equal(urls.length, 2)
  stop()
})

test('daily chart and closed history share a request, only the chart refreshes the forming bar', async t => {
  const previous = { date: '2026-12-15', high: 12, low: 9 }
  const today = { date: day, high: 13, low: 10 }
  const { series, urls } = setup(t, [
    [previous, today],
    [previous, { ...today, high: 14 }],
  ])
  const [rows, history] = await Promise.all([series.readCandles(), series.closedCandles()])
  assert.deepEqual(history, [previous])
  assert.equal(await securitySeries(day, symbol).readCandles(), rows)
  assert.deepEqual(urls, ['/api/candles/sh600000'])
  t.mock.timers.tick(30000)
  assert.deepEqual(await series.closedCandles(), [previous])
  assert.equal(urls.length, 1)
  assert.equal((await series.readCandles()).at(-1).high, 14)
  assert.equal(urls.length, 2)
})

test('alert-only daily history is limited, shared and never truncates a later chart', async t => {
  const previous = { date: '2026-12-15' }
  const full = [{ date: '2026-10-15' }, previous, { date: day }]
  const { series, urls } = setup(t, [full.slice(1), full])
  const short = await Promise.all([series.closedCandles(), series.closedCandles()])
  assert.deepEqual(short, [[previous], [previous]])
  assert.deepEqual(await series.closedCandles(), [previous])
  assert.deepEqual(await series.readCandles(), full)
  assert.deepEqual(urls, ['/api/candles/sh600000?limit=20', '/api/candles/sh600000'])
})

test('daily reads retry after failure and keep ETF and trading sessions separate', async t => {
  const { series, urls } = setup(t, [null, [{ date: day }], [{ date: day }], [{ date: day }]])
  await assert.rejects(series.readCandles())
  assert.deepEqual(await series.closedCandles(), [])
  await securitySeries(day, 'sh510300').readCandles()
  assert.deepEqual(await securitySeries('2026-12-17', symbol).closedCandles(), [{ date: day }])
  assert.equal(urls.length, 4)
  assert.equal(urls[2], '/api/candles/sh510300')
})

test('public quote changes refresh active charts only when the quote minute advances', async t => {
  const { series, urls } = setup(t, [chart, { ...chart, points: [{ time: '10:00', price: 11 }] }])
  const stop = series.subscribe('live', () => {})
  receiveSecurityQuotes(day, { [symbol]: quote('10:00:01', 10) })
  await flush()
  t.mock.timers.tick(6000)
  receiveSecurityQuotes(day, { [symbol]: quote('10:00:08', 11) })
  t.mock.timers.tick(0)
  assert.equal(urls.length, 1)
  receiveSecurityQuotes(day, { [symbol]: quote('10:01:00', 11) })
  t.mock.timers.tick(0)
  await flush()
  assert.equal(series.officialPoints[0].price, 11)
  assert.match(urls[1], /cursors=first$/)
  stop()
  t.mock.timers.tick(6000)
  receiveSecurityQuotes(day, { [symbol]: quote('10:02:00', 11) })
  t.mock.timers.tick(0)
  assert.equal(urls.length, 2)
})

test('ETF 首分钟修订保留唯一开盘点，增量下标仍从 09:31 开始', async t => {
  const opening = { time: '09:30', price: 10, high: 10, low: 10 }
  const minute = { index: 0, price: 11, high: 12, low: 9, amount: 20, volume_lots: 2 }
  const line = { symbol: 'sh510300', kind: 'etf', trade_date: day, cursor: 'first', opening, means: [], points: [minute] }
  const revised = { ...line, replace_from: 0, cursor: 'next', points: [{ ...minute, amount: 30 }] }
  const { series, urls } = setup(t, [line, revised], line.symbol)
  const first = { time: '09:31', price: 11, high: 12, low: 9, amount: 20 }
  assert.deepEqual(await series.read(), [opening, first])
  t.mock.timers.tick(30_000)
  assert.deepEqual(await series.read(), [opening, { ...first, amount: 30 }])
  assert.match(urls[1], /cursors=first$/)
})

for (const kind of ['price', 'etf']) {
  test(kind + ' ignores a shorter full response but accepts a same-minute correction using the retained cursor', async t => {
    const code = kind === 'price' ? symbol : 'sh510300'
    const line =
      kind === 'price'
        ? chart
        : {
            symbol: code,
            kind,
            trade_date: day,
            cursor: 'first',
            means: [1, 2],
            points: [{ index: 120, price: 10, amount: 5, volume_lots: 1 }],
          }
    const { series, urls } = setup(
      t,
      [
        line,
        { ...line, cursor: 'lagging', points: [] },
        { ...line, replace_from: 0, cursor: 'revised', points: [{ ...line.points[0], price: 11 }] },
      ],
      code,
    )
    const first = await series.read()
    assert.equal(first[0].time, kind === 'price' ? '10:00' : '13:01')
    t.mock.timers.tick(30_000)
    assert.equal(await series.read(), first)
    t.mock.timers.tick(30_000)
    assert.equal((await series.read())[0].price, 11)
    assert.match(urls[2], /cursors=first$/)
  })
}

test('visible rows share one read with the alert baseline and release after the final source leaves', async t => {
  const { series, urls } = setup(t, [chart, chart])
  const original = globalThis.EventSource
  globalThis.EventSource = class extends EventTarget {
    close() {}
  }
  t.after(() => {
    globalThis.EventSource = original
  })
  const ranks = subscribeView(day, { source: 'rankings', symbol })
  const anomalies = subscribeView(day, { source: 'anomalies', symbol })
  await flush()
  assert.equal(urls.length, 1)
  const target = { symbol, name: '浦发银行', kind: 'stock' }
  const high = { id: 'high', kind: 'newHigh', target, enabled: true, threshold: 0, minutes: 1 }
  const plan = subscriptionPlan(new AlertBook([high], []))
  const sources = new AlertSources()
  let evaluations = 0
  const stop = sources.observe(day, plan, () => {
    evaluations++
  })
  assert.deepEqual(sources.inputs(day, plan).rules, [])
  await flush()
  assert.equal(evaluations, 1)
  assert.deepEqual(sources.inputs(day, plan).rules, [high])
  assert.deepEqual(sources.inputs(day, plan).history.get(symbol), chart.points)
  assert.equal(urls.length, 1)
  ranks()
  anomalies()
  await flush()
  t.mock.timers.tick(5000)
  series.receive(quote('10:01:00', 13), true)
  t.mock.timers.tick(0)
  await flush()
  assert.equal(urls.length, 2)
  stop()
  await flush()
  t.mock.timers.tick(5000)
  series.receive(quote('10:02:00', 14), true)
  t.mock.timers.tick(0)
  assert.equal(urls.length, 2)
})

test('复盘查看另一日分时不切走实盘报警和画中画的共享行情池', async t => {
  const historyDay = '2026-12-10'
  const { series, urls } = setup(t, [{ ...chart, trade_date: historyDay }])
  series.receive(quote('10:00:00', 12), true)
  let historical
  const stop = subscribeChart(historyDay, 'history', symbol, false, view => {
    historical = view
  })
  await flush()
  assert.equal(historical.points[0].price, 10)
  assert.equal(securitySeries(day, symbol), series)
  assert.equal(series.liveQuote.price, 12)
  assert.deepEqual(urls, ['/api/series?date=' + historyDay + '&symbols=' + symbol + '&review=true'])
  stop()
})

test('同轮首读与分钟校正每批最多十只，缺失项保留游标空位', async t => {
  setup(t, [])
  const batches = []
  t.mock.method(globalThis, 'fetch', async url => {
    const params = new URL(url, 'http://localhost').searchParams
    const symbols = params.get('symbols').split(',')
    batches.push([symbols, params.get('cursors')])
    const rows = symbols.map(symbol => [symbol, { ...chart, symbol, cursor: symbol }])
    if (batches.length === 1) rows.splice(1, 1)
    return Response.json(Object.fromEntries(rows))
  })
  const entries = Array.from({ length: 21 }, (_, i) => securitySeries(day, 'sh' + (600000 + i)))
  const stops = entries.map(entry => entry.subscribe('live', () => {}))
  await flush()
  assert.deepEqual(
    batches.map(([symbols]) => symbols.length),
    [10, 10, 1],
  )
  assert.equal(entries[1].view.state, 'failed')
  assert.equal(entries[2].view.state, 'ready')
  t.mock.timers.tick(6000)
  for (const entry of entries) {
    for (const time of ['10:00:01', '10:01:00']) entry.receive({ ...quote(time, 11), symbol: entry.symbol })
  }
  t.mock.timers.tick(0)
  await flush()
  assert.deepEqual(
    batches.slice(3).map(([symbols]) => symbols.length),
    [10, 10, 1],
  )
  for (const [symbols, cursors] of batches.slice(3)) {
    assert.deepEqual(
      cursors.split(','),
      symbols.map(code => (code === 'sh600001' ? '' : code)),
    )
  }
  assert.equal(entries[1].view.state, 'ready')
  for (const stop of stops) stop()
})

test('竞价期间实盘不刷分时，复盘照常读取，开盘只恢复仍在订阅的标的', async t => {
  const { series, urls } = setup(t, [chart, chart])
  t.mock.timers.setTime(Date.parse(day + 'T09:15:00+08:00'))
  const stop = series.subscribe('live', () => {})
  const leave = securitySeries(day, 'sz000001').subscribe('live', () => {})
  await flush()
  assert.deepEqual(urls, [])
  const review = subscribeChart(day, 'history', symbol, false, () => {})
  await flush()
  assert.equal(urls.length, 1)
  assert.match(urls[0], /review=true$/)
  leave()
  t.mock.timers.tick(899_999)
  await series.read()
  assert.equal(urls.length, 1)
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(urls.slice(1), ['/api/series?date=' + day + '&symbols=' + symbol])
  assert.equal(series.view.state, 'ready')
  review()
  stop()
})
