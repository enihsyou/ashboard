import assert from 'node:assert/strict'
import test from 'node:test'
import { clearMarketCache, readPrevious, readSnapshot, savePrevious, saveSnapshot } from '../src/market-cache.ts'

test.beforeEach((t) => {
  const entries = new Map()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => entries.get(key),
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  } })
  t.after(() => { delete globalThis.localStorage })
  t.mock.method(Date, 'now', () => Date.parse('2026-12-14T09:30:00+08:00'))
})

test('clearing market data preserves watchlist and preferences', () => {
  const trade_date = '2026-12-14'
  localStorage.setItem('ashboard:watchlist', '[]')
  localStorage.setItem('ashboard:theme', 'dark')
  saveSnapshot({ trade_date, indexes: [], apac: [], breadth: {}, turnover: {}, anomalies: {} })
  savePrevious(trade_date, [{ previous: 50 }])
  clearMarketCache()
  assert.equal(readSnapshot(), undefined)
  assert.equal(readPrevious(trade_date), undefined)
  assert.equal(localStorage.getItem('ashboard:watchlist'), '[]')
  assert.equal(localStorage.getItem('ashboard:theme'), 'dark')
})

test('browser cache keeps the current snapshot and its previous turnover, with a bounded lifetime', () => {
  const friday = { trade_date: '2026-12-11', indexes: [], apac: [], breadth: { up: 1800 }, turnover: {}, anomalies: {} }
  saveSnapshot(friday)
  saveSnapshot({ trade_date: null })
  assert.deepEqual(readSnapshot(), friday)
  savePrevious(friday.trade_date, [{ previous: 50 }])
  assert.equal(readPrevious(friday.trade_date).points[0].previous, 50)
  assert.equal(readPrevious('2026-12-14'), undefined)
  saveSnapshot({ ...friday, trade_date: '2026-12-14' })
  savePrevious('2026-12-14', [{ previous: 80 }])
  assert.equal(JSON.parse(localStorage.getItem('ashboard:snapshot:v2')).trade_date, '2026-12-14')
  assert.equal(readPrevious('2026-12-14').points[0].previous, 80)
  Date.now.mock.mockImplementation(() => Date.parse('2026-12-22T00:00:00+08:00'))
  assert.equal(readSnapshot(), undefined)
  assert.equal(readPrevious('2026-12-14'), undefined)
  assert.equal(localStorage.getItem('ashboard:snapshot:v2'), undefined)
  assert.equal(localStorage.getItem('ashboard:previous:v1'), undefined)
  assert.ok(localStorage.getItem('ashboard:diagnostics:v1'))
})
