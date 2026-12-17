import assert from 'node:assert/strict'
import test from 'node:test'
import { applyChart, chartSymbols, createChartLoader, fetchIntraday, reviewCharts } from '../src/intraday.ts'

const day = '2026-12-11'
const index = { symbol: 'sh000001', price: 3002, chart_state: 'ready', points: [] }
const snapshot = {
  trade_date: day,
  indexes: [index, { ...index, symbol: 'HZ5017' }],
  breadth: { points_state: 'ready', points: [], up: 2010 },
}

test('only mainland chart notifications refresh lines, independently of quotes and counts', () => {
  assert.deepEqual(chartSymbols(snapshot), ['sh000001', 'breadth'])
  assert.deepEqual(chartSymbols(snapshot, { index_quotes: [index], breadth_counts: { up: 2011 } }), [])
  assert.deepEqual(chartSymbols(snapshot, { index_charts: [index] }), ['sh000001'])
  assert.deepEqual(chartSymbols(snapshot, { breadth_points: [] }), ['breadth'])
})

test('dated lines cannot overwrite a newer quote, current breadth count or another session', () => {
  const price = { trade_date: day, symbol: index.symbol, kind: 'price', points: [{ price: 3001 }] }
  assert.equal(applyChart(snapshot, { ...price, trade_date: '2026-12-10' }), snapshot)
  const next = applyChart(snapshot, price)
  assert.equal(next.indexes[0].price, 3002)
  assert.equal(next.indexes[0].points[0].price, 3001)
  const counts = applyChart(next, { trade_date: day, kind: 'breadth', points: [{ up: 1999 }] })
  assert.equal(counts.breadth.up, 2010)
  assert.equal(counts.breadth.points[0].up, 1999)
})

test('review retains other series if one request fails', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url)
    if (url.includes('breadth')) return new Response(null, { status: 503 })
    return Response.json({ trade_date: day, kind: 'price', symbol: index.symbol, points: [{ momentum: 12 }] })
  })
  const result = await reviewCharts(snapshot, new AbortController().signal)
  assert.deepEqual(calls, ['/api/intraday/sh000001?date=2026-12-11&review=true', '/api/intraday/breadth?date=2026-12-11&review=true'])
  assert.equal(result.indexes[0].points[0].momentum, 12)
  assert.deepEqual(result.breadth.points, [])
})

test('refresh replaces the open minute repeatedly, appends and resets on a full response or new day', async t => {
  const calls = []
  const responses = [
    [day, null, [1, 2]], [day, 1, [3]], [day, 1, [4]], [day, 1, [5, 6]],
    [day, null, [7, 8, 9]], ['2026-12-14', null, [10]],
  ]
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url)
    const [trade_date, replace_from, prices] = responses.shift()
    return Response.json({ symbol: index.symbol, kind: 'price', trade_date, replace_from,
      cursor: String(calls.length), points: prices.map(price => ({ price })) })
  })
  let previous
  for (const expected of [[1, 2], [1, 3], [1, 4], [1, 5, 6], [7, 8, 9], [10]]) {
    const date = responses[0][0]
    previous = await fetchIntraday(index.symbol, date, { previous })
    assert.deepEqual(previous.points.map(point => point.price), expected)
  }
  assert.deepEqual(calls.map(url => new URL(url, 'http://localhost').searchParams.get('cursor')),
    [null, '1', '2', '3', '4', null])
})

test('breadth refresh uses the requesting baseline and ignores cancelled responses', async t => {
  const previous = { symbol: 'breadth', trade_date: day, kind: 'breadth', cursor: 'base', points: [{ up: 1 }, { up: 2 }] }
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    ...previous, replace_from: 1, points: [{ up: 3 }], cursor: 'next',
  }))
  const controller = new AbortController()
  const pending = fetchIntraday('breadth', day, { previous, signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await assert.rejects(fetchIntraday('breadth', day), /baseline/)
  const result = await fetchIntraday('breadth', day, { previous })
  assert.deepEqual(result.points, [{ up: 1 }, { up: 3 }])
  assert.equal(previous.points[1].up, 2)
})

test('daily turnover uses its own endpoint, updates the last minute and scopes the cursor to its date', async t => {
  const turnover = { feed: { status: 'live' }, points: [] }
  const initial = { ...snapshot, turnover }
  assert.deepEqual(chartSymbols(initial), ['sh000001', 'breadth', 'turnover'])
  assert.deepEqual(chartSymbols(initial, { turnover }), ['turnover'])
  assert.deepEqual(chartSymbols(initial, { breadth_counts: { up: 2011 } }), [])
  const calls = []
  const prior = '2026-12-10'
  const rows = [
    [day, null, [100, 120]], [day, 1, [125, 150]], [prior, null, [90, 100]], [day, null, [101]],
  ]
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url)
    const [trade_date, replace_from, totals] = rows.shift()
    return Response.json({ kind: 'turnover', symbol: 'turnover', trade_date, replace_from,
      cursor: 'daily', points: totals.map(total => ({ total })) })
  })
  const first = await fetchIntraday('turnover', day)
  const newer = await fetchIntraday('turnover', day, { previous: first })
  const previous = await fetchIntraday('turnover', prior, { previous: newer })
  const updated = applyChart(initial, newer)
  assert.deepEqual(updated.turnover.points.map(point => point.total), [100, 125, 150])
  assert.equal(applyChart(updated, previous), updated)
  await assert.rejects(fetchIntraday('turnover', prior), /Unexpected intraday series/)
  assert.deepEqual(calls, [`/api/turnover?date=${day}`, `/api/turnover?date=${day}&cursor=daily`,
    `/api/turnover?date=${prior}`, `/api/turnover?date=${prior}`])
})

test('background keeps alert index history and resumes only the paused charts', t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    requests.push({ url: url.split('?')[0], signal })
    return new Response(null, { status: 503 })
  })
  const charts = createChartLoader(() => {})
  const market = { ...snapshot, turnover: { feed: { status: 'live' } } }
  charts.refresh(day, chartSymbols(market))
  charts.select(new Set([index.symbol]), market)
  assert.deepEqual(requests.map(r => r.signal.aborted), [false, true, true])
  requests.length = 0
  charts.refresh(day, chartSymbols(market))
  assert.deepEqual(requests.map(r => r.url), ['/api/intraday/sh000001'])
  charts.select(undefined, market)
  assert.deepEqual(requests.map(r => r.url), ['/api/intraday/sh000001', '/api/intraday/breadth', '/api/turnover'])
  charts.reset()
  assert.ok(requests.every(r => r.signal.aborted))
})
