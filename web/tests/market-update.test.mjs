import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeMarketUpdate } from '../src/merge-market-update.ts'

const quote = { symbol: 'sz399001', price: 12, points: [], chart_state: 'loading', chart_feed: {} }
const chart = { ...quote, price: 10, chart_state: 'ready', points: [{ price: 11 }], chart_feed: { as_of: '10:00' } }
const failed = { ...quote, chart_state: 'failed' }
const snapshot = { indexes: [], trade_date: '2026-12-11', shanghai_funding: { main_net: 12 }, breadth: { points: [1] } }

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
  const next = mergeMarketUpdate(snapshot, { breadth_points: null })
  assert.deepEqual(next, snapshot)
  assert.equal(next.breadth, snapshot.breadth)
  const cleared = mergeMarketUpdate(next, { trade_date: null, shanghai_funding: null, breadth_points: [] })
  assert.deepEqual(cleared, { ...snapshot, trade_date: null, shanghai_funding: null, breadth: { points: [] } })
})

test('breadth counts, state and distribution merge independently', () => {
  const feed = { status: 'live' }
  const next = mergeMarketUpdate(snapshot, {
    breadth_counts: { up: 0 }, breadth_points_state: 'failed', breadth_distribution: { bins: [], feed },
  })
  assert.deepEqual(next.breadth, { points: [1], up: 0, points_state: 'failed', bins: [], distribution_feed: feed })
})
