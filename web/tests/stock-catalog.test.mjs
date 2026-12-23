import assert from 'node:assert/strict'
import test from 'node:test'
import { watchResults, priceDecimals, watchCategory, addWatchStock, searchStocks, loadCatalog, stockSuggestions } from '../src/stock-catalog.ts'

test('catalog is fetched on demand and reused until the next Shanghai day', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json([]))
  const midnight = Date.parse('2026-12-13T00:00:00+08:00')
  const first = loadCatalog('stock', midnight - 1000)
  assert.equal(loadCatalog('stock', midnight - 900), first)
  await first
  await loadCatalog('stock', midnight - 1)
  assert.equal(fetch.mock.callCount(), 1)
  await loadCatalog('stock', midnight)
  assert.equal(fetch.mock.callCount(), 2)
  const tomorrow = midnight + 86_400_000
  fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }))
  await assert.rejects(loadCatalog('stock', tomorrow))
  assert.deepEqual(await loadCatalog('stock', tomorrow), [])
  assert.equal(fetch.mock.callCount(), 4)
  const funds = loadCatalog('etf', tomorrow)
  assert.equal(loadCatalog('etf', tomorrow), funds)
  await funds
  assert.equal(fetch.mock.callCount(), 5)
  assert.equal(fetch.mock.calls.at(-1).arguments[0], '/api/catalog?kind=etf')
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

test('remote search has room for excluded stocks', async (t) => {
  const signal = new AbortController().signal
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.signal, signal)
    requests.push(decodeURIComponent(url))
    return Response.json([])
  })
  await searchStocks('银行', 2, signal)
  assert.deepEqual(requests, ['/api/catalog?kind=stock&q=银行&limit=10'])
})

test('quick add stores only stock fields and preserves existing watchlist entries', () => {
  const stocks = [{ symbol: 'sh600000', name: '浦发银行', kind: 'stock' }]
  const target = { symbol: 'sz000001', name: '平安银行', kind: 'stock', anchor: {}, x: 10, y: 20 }
  const next = addWatchStock(stocks, target)
  assert.deepEqual(next, [...stocks, { symbol: target.symbol, name: target.name, kind: target.kind }])
  assert.equal(addWatchStock(next, target), next)
})

test('watch categories follow numeric prefixes and ETF codes survive selection', () => {
  for (const term of ['5', '51', 'SH588000', '15', 'sz159915']) assert.equal(watchCategory(term), 'ETF')
  for (const term of ['00', '30', '68', 'sh600000']) assert.equal(watchCategory(term), '证券')
  for (const term of ['', '1', '沪深300', '50ETF']) assert.equal(watchCategory(term), undefined)
  for (const symbol of ['sh510300', 'sh551580', 'sh588000', 'sz158001', 'sz159915']) {
    const fund = { symbol, name: '示例ETF', kind: 'etf' }
    assert.equal(priceDecimals(fund.kind), 3)
    assert.deepEqual(stockSuggestions([fund], [], symbol.slice(2)), [fund])
    assert.deepEqual(stockSuggestions([fund], addWatchStock([], fund), 'ETF'), [])
  }
  assert.equal(priceDecimals('stock'), 2)
  assert.equal(priceDecimals('index'), 2)
})

test('watch search separates existing matches from new choices even before the catalogs load', () => {
  const stock = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
  const fund = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
  const other = { symbol: 'sz159919', name: '沪深300ETF嘉实', kind: 'etf' }
  const stocks = [stock, fund]
  for (const term of ['510300', 'sh510300', '沪深300etf']) {
    assert.deepEqual(watchResults(stocks, [], [other], 'ETF', term), { selected: [fund], suggestions: [] })
  }
  assert.deepEqual(watchResults(stocks, [], [fund, other], '全部', '沪深'), { selected: [fund], suggestions: [other] })
  assert.deepEqual(watchResults(stocks, [], [], '证券', '浦发').selected, [stock])
  assert.deepEqual(watchResults(stocks, [], [], '全部', '不存在'), { selected: [], suggestions: [] })
  assert.deepEqual(watchResults(stocks, [], [], '全部', '').selected, stocks)
})
