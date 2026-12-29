import assert from 'node:assert/strict'
import test from 'node:test'
import {
  targetChoices,
  watchResults,
  priceDecimals,
  watchCategory,
  addToWatchlist,
  planWatchImport,
  searchStocks,
  loadCatalog,
  securitySuggestions,
} from '../src/securities/security-catalog.ts'

test('catalog is fetched on demand and reused until the next Shanghai day', async t => {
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
  assert.deepEqual(securitySuggestions(rows, selected, '银行'), expected)
  assert.deepEqual(securitySuggestions(rows.slice(0, 10), selected, '600'), expected)
  assert.deepEqual(securitySuggestions(rows, selected, '600010'), [])
  assert.deepEqual(securitySuggestions([{ symbol: 'sz000001', name: 'ST示例' }], [], 'st').length, 1)
})

test('remote search has room for excluded stocks', async t => {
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

test('quick add stores only security fields and preserves existing watchlist entries', () => {
  const stocks = [{ symbol: 'sh600000', name: '浦发银行', kind: 'stock' }]
  const target = { symbol: 'sz000001', name: '平安银行', kind: 'stock', anchor: {}, x: 10, y: 20 }
  const next = addToWatchlist(stocks, target)
  assert.deepEqual(next, [...stocks, { symbol: target.symbol, name: target.name, kind: target.kind }])
  assert.equal(addToWatchlist(next, target), next)
})

test('watch categories follow numeric prefixes and ETF codes survive selection', () => {
  for (const term of ['5', '51', 'SH588000', '15', 'sz159915']) assert.equal(watchCategory(term), 'etf')
  for (const term of ['00', '30', '68', 'sh600000']) assert.equal(watchCategory(term), 'stock')
  for (const term of ['', '1', '沪深300', '50ETF']) assert.equal(watchCategory(term), undefined)
  for (const symbol of ['sh510300', 'sh551580', 'sh588000', 'sz158001', 'sz159915']) {
    const fund = { symbol, name: '示例ETF', kind: 'etf' }
    assert.equal(priceDecimals(fund.kind), 3)
    assert.deepEqual(securitySuggestions([fund], [], symbol.slice(2)), [fund])
    assert.deepEqual(securitySuggestions([fund], addToWatchlist([], fund), 'ETF'), [])
  }
  assert.equal(priceDecimals('stock'), 2)
  assert.equal(priceDecimals('index'), 2)
})

test('ETF picker keeps existing targets first and supplements them with distinct catalog symbols', () => {
  const current = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
  const other = { symbol: 'sz159919', name: '沪深300ETF嘉实', kind: 'etf' }
  const catalog = [other, { ...current }]
  assert.deepEqual(targetChoices([current], '', catalog), [current])
  assert.deepEqual(targetChoices([current], '300'), [current])
  assert.deepEqual(targetChoices([current], '沪深300etf', catalog), [current, other])
  assert.deepEqual(targetChoices([], '159919', catalog), [other])
})

test('watch search separates existing matches from new choices even before the catalogs load', () => {
  const stock = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
  const fund = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
  const other = { symbol: 'sz159919', name: '沪深300ETF嘉实', kind: 'etf' }
  const stocks = [stock, fund]
  assert.deepEqual(watchResults(stocks, [], [], 'stock', '').selected, [stock])
  assert.deepEqual(watchResults(stocks, [], [], 'etf', '').selected, [fund])
  for (const term of ['510300', 'sh510300', '沪深300etf']) {
    assert.deepEqual(watchResults(stocks, [], [other], 'etf', term), { selected: [fund], suggestions: [] })
  }
  assert.deepEqual(watchResults(stocks, [], [fund, other], 'all', '沪深'), { selected: [fund], suggestions: [other] })
  assert.deepEqual(watchResults(stocks, [], [], 'stock', '浦发').selected, [stock])
  assert.deepEqual(watchResults(stocks, [], [], 'all', '不存在'), { selected: [], suggestions: [] })
  assert.deepEqual(watchResults(stocks, [], [], 'all', '').selected, stocks)
})

test('batch watch import parses mixed code formats, deduplicates, and supports append and replace', () => {
  const catalog = [
    { symbol: 'sh603319', name: '美湖股份', kind: 'stock', extra: 1 },
    { symbol: 'sz002050', name: '三花智控', kind: 'stock' },
    { symbol: 'sh688825', name: '长鑫科技', kind: 'stock' },
    { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' },
    { symbol: 'sz159915', name: '创业板ETF', kind: 'etf' },
  ]
  const current = [{ symbol: 'sz002050', name: '三花智控', kind: 'stock' }]
  const text = `
    1. 603319 美湖股份  20.03  1000319593
    002050 三花智控, SH688825; 510300.SH
    创业板(sz.159915) 重复603319 金额603319.12 小数12.345678
    830001.BJ sz603319 sh510300.sz 609999 609999
  `

  const appended = planWatchImport(text, catalog, current, 'append')
  assert.deepEqual(appended.matched, [
    { symbol: 'sh603319', name: '美湖股份', kind: 'stock' },
    { symbol: 'sz002050', name: '三花智控', kind: 'stock' },
    { symbol: 'sh688825', name: '长鑫科技', kind: 'stock' },
    { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' },
    { symbol: 'sz159915', name: '创业板ETF', kind: 'etf' },
  ])
  assert.deepEqual(
    appended.added.map(s => s.symbol),
    ['sh603319', 'sh688825', 'sh510300', 'sz159915'],
  )
  assert.deepEqual(
    appended.existing.map(s => s.symbol),
    ['sz002050'],
  )
  assert.deepEqual(appended.unknown, ['830001.BJ', 'sz603319', 'sh510300.sz', '609999'])
  assert.deepEqual(
    appended.next.map(s => s.symbol),
    ['sz002050', 'sh603319', 'sh688825', 'sh510300', 'sz159915'],
  )

  const replaced = planWatchImport('603319 美湖股份\n510300', catalog, current, 'replace')
  assert.deepEqual(replaced.next, [
    { symbol: 'sh603319', name: '美湖股份', kind: 'stock' },
    { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' },
  ])
  assert.deepEqual(replaced.unknown, [])
})
