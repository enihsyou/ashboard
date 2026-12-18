import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeMarketUpdate } from '../src/merge-market-update.ts'

const quote = { symbol: 'sz399001', price: 12, points: [], chart_state: 'loading', chart_feed: {} }
const chart = { ...quote, price: 10, chart_state: 'ready', points: [{ price: 11 }], chart_feed: { as_of: '10:00' } }
const failed = { ...quote, chart_state: 'failed' }
const snapshot = { indexes: [], trade_date: '2026-12-11', index_funding: { sh000001: { main_net: 12 } }, breadth: { points: [1] } }

test('charts precede quotes, including a failed first chart when the quote has points', () => {
  const next = mergeMarketUpdate(snapshot, { index_charts: [failed], index_quotes: [chart] })
  assert.deepEqual(next.indexes, [{ ...failed, price: 10 }])
  const ready = mergeMarketUpdate(next, { index_charts: [chart], index_quotes: [quote] })
  assert.deepEqual(ready.indexes, [{ ...chart, price: 12 }])
  const retry = mergeMarketUpdate(ready, { index_quotes: [{ ...quote, price: 13 }] })
  assert.deepEqual(retry.indexes, [{ ...chart, price: 13 }])
  assert.equal(ready.indexes[0].price, 12)
})

test('a slow subscriber applies the accepted failure even if it missed the chart reset', () => {
  const old = { ...snapshot, indexes: [chart] }
  const reset = mergeMarketUpdate(old, { index_charts: [{ ...chart, points: [] }] })
  const update = { index_charts: [failed] }
  const replay = mergeMarketUpdate(old, update)
  assert.deepEqual(replay, mergeMarketUpdate(reset, update))
  assert.deepEqual(replay.indexes, [{ ...failed, price: chart.price }])
})

test('Hong Kong replaces the whole quote and follows domestic indexes regardless of arrival order', () => {
  const hk = { ...chart, symbol: 'HZ5017' }
  const first = mergeMarketUpdate(snapshot, { hong_kong: hk })
  const next = mergeMarketUpdate(first, { index_quotes: [quote], hong_kong: { ...hk, price: 14 } })
  assert.deepEqual(next.indexes, [quote, { ...hk, price: 14 }])
})

test('omission preserves fields, explicit null clears nullable fields, and empty arrays replace data', () => {
  const next = mergeMarketUpdate(snapshot, {})
  assert.deepEqual(next, snapshot)
  assert.equal(next.breadth, snapshot.breadth)
  const cleared = mergeMarketUpdate(next, { index_funding: null, breadth_points: [] })
  assert.deepEqual(cleared, { ...snapshot, index_funding: null, breadth: { points: [] } })
})

test('breadth counts and chart state merge independently', () => {
  const next = mergeMarketUpdate(snapshot, {
    breadth_counts: { up: 0 }, breadth_points_state: 'failed',
  })
  assert.deepEqual(next.breadth, { points: [1], up: 0, points_state: 'failed' })
})

test('out-of-order updates preserve dashboard order and keep unlisted indexes last', () => {
  const symbols = ['sh000001', 'sz399001', 'sz399006', 'sh000688', 'HZ5017', 'other']
  const rows = symbols.map(symbol => ({ ...quote, symbol }))
  const first = mergeMarketUpdate(snapshot, { index_quotes: [rows[5], rows[3]], hong_kong: rows[4] })
  const next = mergeMarketUpdate(first, { index_quotes: [rows[2], rows[0], rows[1]] })
  assert.deepEqual(next.indexes, rows)
})

test('public stock deltas retain other ranked symbols and drop departed anomalies', () => {
  const previous = { ...snapshot, rankings: { rising: [{ symbol: 'a' }], falling: [] },
    stock_quotes: { a: { price: 10 }, b: { price: 20 } } }
  const next = mergeMarketUpdate(previous, { anomalies: { items: [{ symbol: 'c' }, { symbol: 'c' }] },
    stock_quotes: { c: { price: 30 } } })
  assert.deepEqual(next.stock_quotes, { a: { price: 10 }, c: { price: 30 } })
  assert.equal(previous.stock_quotes.b.price, 20)
})

test('APAC deltas replace only the polled symbols and retain carousel order', () => {
  const japan = { ...quote, symbol: 'N225' }
  const korea = { ...quote, symbol: 'KS11' }
  const taiwan = { ...quote, symbol: 'TWII' }
  const old = { ...snapshot, apac: [korea, taiwan] }
  const revised = { ...taiwan, price: 13 }
  const next = mergeMarketUpdate(old, { apac: [revised, japan] })
  assert.deepEqual(next.apac, [japan, korea, revised])
  assert.equal(next.apac[1], korea)
  assert.equal(old.apac[1], taiwan)
  assert.equal(mergeMarketUpdate(next, { phase: 'break' }).apac, next.apac)
})
