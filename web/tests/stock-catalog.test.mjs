import assert from 'node:assert/strict'
import test from 'node:test'
import { addWatchStock, fetchStocks, loadCatalog, stockSuggestions } from '../src/stock-catalog.ts'

test('catalog is fetched on demand and reused until the next Shanghai day', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json([]))
  const midnight = Date.parse('2026-12-13T00:00:00+08:00')
  const first = loadCatalog(midnight - 1000)
  assert.equal(loadCatalog(midnight - 900), first)
  await first
  await loadCatalog(midnight - 1)
  assert.equal(fetch.mock.callCount(), 1)
  await loadCatalog(midnight)
  assert.equal(fetch.mock.callCount(), 2)
  const tomorrow = midnight + 86_400_000
  fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }))
  assert.equal(await loadCatalog(tomorrow), undefined)
  assert.deepEqual(await loadCatalog(tomorrow), [])
  assert.equal(fetch.mock.callCount(), 4)
})

test('local and remote matches skip selected stocks and preserve catalog order', () => {
  const rows = Array.from({ length: 12 }, (_, index) => ({ symbol: `sh6000${10 + index}`, name: `银行${index}` }))
  const selected = [rows[0], rows[3]]
  const expected = [rows[1], rows[2], ...rows.slice(4, 10)]
  assert.deepEqual(stockSuggestions(rows, selected, '银行'), expected)
  assert.deepEqual(stockSuggestions(rows.slice(0, 10), selected, '600'), expected)
  assert.deepEqual(stockSuggestions(rows, selected, '600010'), [])
  assert.deepEqual(stockSuggestions([{ symbol: 'sz000001', name: 'ST示例' }], [], 'st').length, 1)
})

test('catalog and fallback use the same endpoint with room for excluded stocks', async (t) => {
  const signal = new AbortController().signal
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.signal, signal)
    requests.push(decodeURIComponent(url))
    return Response.json([])
  })
  await fetchStocks(signal)
  await fetchStocks(signal, '银行', 2)
  assert.deepEqual(requests, ['/api/stocks', '/api/stocks?q=银行&limit=10'])
})

test('quick add stores only stock fields and preserves existing watchlist entries', () => {
  const stocks = [{ symbol: 'sh600000', name: '浦发银行' }]
  const target = { symbol: 'sz000001', name: '平安银行', anchor: {}, x: 10, y: 20 }
  const next = addWatchStock(stocks, target)
  assert.deepEqual(next, [...stocks, { symbol: target.symbol, name: target.name, addedAt: next[1].addedAt }])
  assert.ok(Number.isFinite(Date.parse(next[1].addedAt)))
  assert.equal(addWatchStock(next, target), next)
})
