import assert from 'node:assert/strict'
import test from 'node:test'
import { applySeriesDelta, fetchLine } from '../src/market/intraday.ts'

const day = '2026-12-11'
const index = { symbol: 'sh000001' }

test('a partial response requires a matching day, symbol, kind, cursor and prefix length', () => {
  const base = {
    kind: 'funding',
    symbol: 'funding',
    trade_date: day,
    cursor: '1.old',
    points: [{ market: { main_net: 1 } }, { market: { main_net: 2 } }],
  }
  const delta = { ...base, cursor: '2.new', replace_from: 1, points: [{ market: { main_net: 3 } }, { market: { main_net: 4 } }] }
  for (const change of [{ cursor: null }, { kind: 'price' }, { symbol: 'turnover' }, { trade_date: '2026-12-10' }, { points: [] }]) {
    assert.throws(() => applySeriesDelta({ ...base, ...change }, delta), /baseline/)
  }
  assert.deepEqual(
    applySeriesDelta(base, delta).points.map(row => row.market.main_net),
    [1, 3, 4],
  )
  assert.equal(applySeriesDelta(base, { ...delta, replace_from: null }).points, delta.points)
})

test('refresh replaces the open minute repeatedly, appends and resets on a full response or new day', async t => {
  const calls = []
  const responses = [
    [day, null, [1, 2]],
    [day, 1, [3]],
    [day, 1, [4]],
    [day, 1, [5, 6]],
    [day, null, [7, 8, 9]],
    ['2026-12-14', null, [10]],
  ]
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url)
    const [trade_date, replace_from, prices] = responses.shift()
    return Response.json({
      [index.symbol]: {
        symbol: index.symbol,
        kind: 'price',
        trade_date,
        replace_from,
        cursor: String(calls.length),
        points: prices.map(price => ({ price })),
      },
    })
  })
  let previous
  for (const expected of [[1, 2], [1, 3], [1, 4], [1, 5, 6], [7, 8, 9], [10]]) {
    const date = responses[0][0]
    previous = await fetchLine(index.symbol, date, { previous })
    assert.deepEqual(
      previous.points.map(point => point.price),
      expected,
    )
  }
  assert.deepEqual(
    calls.map(url => new URL(url, 'http://localhost').searchParams.get('cursors')),
    [null, '1', '2', '3', '4', null],
  )
})

test('breadth refresh uses the requesting baseline and ignores cancelled responses', async t => {
  const previous = {
    symbol: 'breadth',
    trade_date: day,
    kind: 'breadth',
    cursor: 'base',
    points: [{ movers: { up: 1, down: 0 } }, { movers: { up: 2, down: 0 } }],
  }
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      breadth: {
        ...previous,
        replace_from: 1,
        points: [{ movers: { up: 3, down: 0 } }],
        cursor: 'next',
      },
    }),
  )
  const controller = new AbortController()
  const pending = fetchLine('breadth', day, { previous, signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await assert.rejects(fetchLine('breadth', day), /baseline/)
  const result = await fetchLine('breadth', day, { previous })
  assert.deepEqual(result.points, [{ movers: { up: 1, down: 0 } }, { movers: { up: 3, down: 0 } }])
  assert.equal(previous.points[1].movers.up, 2)
})

test('turnover uses the same cursor protocol and rejects a response from another date', async t => {
  const calls = []
  const prior = '2026-12-10'
  const rows = [
    [day, null, [100, 120]],
    [day, 1, [125, 150]],
    [prior, null, [90, 100]],
    [day, null, [101]],
  ]
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url)
    const [trade_date, replace_from, totals] = rows.shift()
    return Response.json({
      turnover: {
        kind: 'turnover',
        symbol: 'turnover',
        trade_date,
        replace_from,
        cursor: 'daily',
        points: totals.map(total => ({ total })),
      },
    })
  })
  const first = await fetchLine('turnover', day)
  const newer = await fetchLine('turnover', day, { previous: first })
  const previous = await fetchLine('turnover', prior, { previous: newer })
  assert.deepEqual(
    newer.points.map(point => point.total),
    [100, 125, 150],
  )
  assert.deepEqual(
    previous.points.map(point => point.total),
    [90, 100],
  )
  await assert.rejects(fetchLine('turnover', prior), /Unexpected series/)
  const url = date => '/api/series?date=' + date + '&symbols=turnover'
  assert.deepEqual(calls, [url(day), url(day) + '&cursors=daily', url(prior), url(prior)])
})
