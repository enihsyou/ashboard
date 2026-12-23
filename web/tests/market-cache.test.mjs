import assert from 'node:assert/strict'
import test from 'node:test'
import { flushLifetime } from '../src/diagnostics.ts'
import { clearMarketCache, readTurnover, readSnapshot, saveTurnover, saveSnapshot } from '../src/market-cache.ts'
import { readIntradayHistory, saveIntradayHistory } from '../src/intraday-history.ts'

test.beforeEach((t) => {
  const entries = new Map()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    get length() { return entries.size },
    key: index => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  } })
  t.after(() => { delete globalThis.localStorage })
  t.mock.method(Date, 'now', () => Date.parse('2026-12-14T09:30:00+08:00'))
})

test('clearing market data removes both history formats and preserves preferences and statistics', () => {
  const trade_date = '2026-12-14'
  localStorage.setItem('ashboard:watchlist', '[]')
  localStorage.setItem('ashboard:theme', 'dark')
  saveSnapshot({ trade_date, quotes: {}, charts: {}, stocks: {}, breadth: {}, funding: {}, anomalies: {} })
  saveTurnover(trade_date, [{ total: 50 }])
  const historyKeys = ['ashboard:alert-history:v1', 'ashboard:intraday-anomalies',
    'ashboard:alert-history:v1:2026-12-14', 'ashboard:intraday-anomalies:2026-12-14']
  for (const key of historyKeys) localStorage.setItem(key, '{}')
  localStorage.setItem('ashboard:diagnostics:v1', '{}')
  clearMarketCache()
  assert.equal(readSnapshot(), undefined)
  assert.equal(readTurnover(trade_date), undefined)
  assert.equal(localStorage.getItem('ashboard:watchlist'), '[]')
  assert.equal(localStorage.getItem('ashboard:theme'), 'dark')
  for (const key of historyKeys) assert.equal(localStorage.getItem(key), null)
  assert.ok(localStorage.getItem('ashboard:diagnostics:v1'))
})

test('intraday history keeps separate dates, restores legacy rows, and has no row cap', () => {
  const older = '2026-12-11'
  const newer = '2026-12-14'
  const item = { id: 'intraday-high', symbol: 'sz000001', name: '平安银行', time: '10:00:06',
    kind: 'stock', label: '当日新高', direction: 'up', value: '12.34' }
  localStorage.setItem('ashboard:intraday-anomalies', JSON.stringify({ date: older, items: [item, null] }))
  assert.deepEqual(readIntradayHistory(older), [item])
  assert.equal(readIntradayHistory(newer), undefined)
  const items = Array.from({ length: 101 }, (_, i) => ({ ...item, id: `intraday-high-${i}` }))
  saveIntradayHistory(newer, [...items, { id: 'unrelated' }])
  assert.deepEqual(readIntradayHistory(newer), items)
  assert.deepEqual(readIntradayHistory(older), [item])
  localStorage.setItem('ashboard:intraday-anomalies:' + newer, '{')
  assert.equal(readIntradayHistory(newer), undefined)
  assert.deepEqual(readIntradayHistory(older), [item])
})

test('browser cache keeps the current snapshot and its previous turnover, with a bounded lifetime', () => {
  const friday = { trade_date: '2026-12-11', quotes: {}, charts: {}, stocks: {}, breadth: { up: 1800 }, funding: {}, anomalies: {} }
  saveSnapshot(friday)
  saveSnapshot({ trade_date: null })
  assert.deepEqual(readSnapshot(), friday)
  saveTurnover(friday.trade_date, [{ total: 50 }])
  assert.equal(readTurnover(friday.trade_date).points[0].total, 50)
  assert.equal(readTurnover('2026-12-14'), undefined)
  saveSnapshot({ ...friday, trade_date: '2026-12-14' })
  saveTurnover('2026-12-14', [{ total: 80 }])
  assert.equal(JSON.parse(localStorage.getItem('ashboard:snapshot:v3')).trade_date, '2026-12-14')
  assert.equal(readTurnover('2026-12-14').points[0].total, 80)
  flushLifetime()
  Date.now.mock.mockImplementation(() => Date.parse('2026-12-22T00:00:00+08:00'))
  assert.equal(readSnapshot(), undefined)
  assert.equal(readTurnover('2026-12-14'), undefined)
  assert.equal(localStorage.getItem('ashboard:snapshot:v3'), null)
  assert.equal(localStorage.getItem('ashboard:turnover:v1'), null)
  assert.ok(localStorage.getItem('ashboard:diagnostics:v1'))
})
