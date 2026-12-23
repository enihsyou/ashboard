import assert from 'node:assert/strict'
import test from 'node:test'
import { configModules, parseConfig, resolveConfig, receivedConfig, serializeConfig } from '../src/config-transfer.ts'

const stock = { symbol: 'sh600000', name: '浦发银行', kind: 'stock', addedAt: '2026-12-11T03:12:15.000Z' }
const rule = { id: '1', kind: 'rise', symbol: stock.symbol, threshold: 2, minutes: 5, enabled: true }

test('configuration round-trips in readable JSON, including stock order and alert targets', async t => {
  const config = {
    theme: 'system', layout: 'tv',
    watchlist: [stock, { symbol: 'sz000001', name: '平安银行', kind: 'stock' }, { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }],
    hiddenAnomalies: ['主力买入', '其他异动'],
    rules: [
      { ...rule, id: 'breadth', symbol: 'down', kind: 'newLow', threshold: 0, minutes: 1 },
      { ...rule, id: 'breadthFlip', symbol: 'breadth', kind: 'flip', threshold: 0, minutes: 1 },
      { ...rule, id: 'fundHigh', symbol: 'sh510300', kind: 'newHigh', threshold: 0, minutes: 1, etfName: '沪深300ETF' },
      { ...rule, id: 'fund', symbol: 'sh510300', kind: 'above', threshold: 4.071, etfName: '沪深300ETF' },
      rule, { ...rule, id: '2', symbol: 'sh000001', kind: 'above', threshold: 3800 },
      { ...rule, id: '3', symbol: 'funding', kind: 'flow' },
      { ...rule, id: '4', kind: 'anomaly', threshold: 0, enabled: false, excludedTypes: ['高位回落'] },
      { ...rule, id: '5', symbol: 'sz000001', kind: 'anomaly', threshold: 0, enabled: false },
    ],
    speech: { voice: false, speed: 1.25 }, stockIndicators: { ma: true, bbi: false },
  }
  const text = serializeConfig(config)
  const saved = JSON.parse(text)
  assert.equal(saved.version, 2)
  assert.doesNotMatch(text, /浦发银行|沪深300ETF|平安银行|etfName|stockName|"name"|addedAt|"id"/)
  assert.deepEqual(saved.watchlist, [stock.symbol, 'sz000001', 'sh510300'])
  assert.deepEqual(saved.rules, [
    { kind: 'newLow', symbol: 'down' },
    { kind: 'flip', symbol: 'breadth' },
    { kind: 'newHigh', symbol: 'sh510300' },
    { kind: 'above', symbol: 'sh510300', threshold: 4.071 },
    { kind: 'rise', symbol: stock.symbol, threshold: 2, minutes: 5 },
    { kind: 'above', symbol: 'sh000001', threshold: 3800 },
    { kind: 'flow', threshold: 2, minutes: 5 },
    { kind: 'anomaly', symbol: stock.symbol, enabled: false, excludedTypes: ['高位回落'] },
    { kind: 'anomaly', symbol: 'sz000001', enabled: false },
  ])
  const parsed = parseConfig(text)
  t.mock.method(globalThis, 'fetch', async url => Response.json(url === '/api/catalog?kind=etf'
    ? [{ symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }]
    : [stock, { symbol: 'sz000001', name: '平安银行', kind: 'stock' }]))
  const restored = await resolveConfig(parsed)
  assert.equal(restored.rules[6].symbol, 'funding')
  assert.equal(serializeConfig(restored), text)
})

test('independent price thresholds get unique local IDs and internal fields stay local', async () => {
  const above = { ...rule, symbol: 'sh000001', kind: 'above', cache: 'private' }
  const text = serializeConfig({ rules: [above, { ...above, threshold: 3, enabled: false }] })
  assert.doesNotMatch(text, /cache|private|minutes|"id"/)
  const { rules } = await resolveConfig(parseConfig(text))
  assert.notEqual(rules[0].id, rules[1].id)
  assert.deepEqual(rules.map(item => [item.threshold, item.enabled]), [[2, true], [3, false]])
})

test('imports resolve detached alerts and ETF names from current catalogs', async t => {
  const symbol = 'sh510300'
  const name = '沪深300ETF华泰柏瑞'
  t.mock.method(globalThis, 'fetch', async url => Response.json(url === '/api/catalog?kind=etf' ? [{ symbol, name, kind: 'etf' }] : [stock]))
  const text = JSON.stringify({ version: 2, watchlist: [symbol], rules: [
    { kind: 'rise', symbol: stock.symbol, threshold: 2, minutes: 5 },
    { kind: 'above', symbol, threshold: 4 },
    { kind: 'etf', symbol, minutes: 5, multiplier: 2, threshold: 1 },
  ] })
  const config = await resolveConfig(receivedConfig(text, configModules))
  assert.deepEqual(config.watchlist, [{ symbol, name, kind: 'etf' }])
  assert.equal(config.rules[0].stockName, stock.name)
  assert.equal(config.rules[1].etfName, name)
  assert.equal(config.rules[2].name, name)
  assert.doesNotMatch(serializeConfig(config), /name|股名|银行|华泰/i)
})

test('imported breakout rules restore the multi-day interval and preserve other alert windows', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json([stock]))
  const rulesToExport = [
    { ...rule, id: 'high', kind: 'newHigh', threshold: 0, minutes: 3 },
    { ...rule, id: 'low', kind: 'newLow', threshold: 0, minutes: 3 },
    rule,
  ]
  const { rules } = await resolveConfig(receivedConfig(serializeConfig({ rules: rulesToExport }), ['rules']))
  assert.deepEqual(rules.map(({ minutes }) => minutes), [1, 1, 5])
})

test('empty lists clear only the specified modules and unrelated properties are ignored', () => {
  assert.deepEqual(parseConfig('{"version":2,"hiddenAnomalies":[]}'), { hiddenAnomalies: [] })
  assert.deepEqual(parseConfig('{"version":2,"watchlist":[],"rules":[],"cache":true}'), { watchlist: [], rules: [] })
  assert.deepEqual(parseConfig('{"version":2,"speech":{"voice":true,"speed":2,"rules":[]}}'),
    { speech: { voice: true, speed: 2 } })
})

test('anomaly filters reject invalid types and duplicate settings for a stock', () => {
  const anomaly = { ...rule, kind: 'anomaly', threshold: 0 }
  for (const labels of [null, '主力买入', ['未知类型'], ['急速下跌', '急速下跌']]) {
    assert.throws(() => parseConfig(serializeConfig({ hiddenAnomalies: labels })), /异动类型/)
    assert.throws(() => parseConfig(JSON.stringify({ version: 2, rules: [{ ...anomaly, excludedTypes: labels }] })), /报警规则/)
  }
  const duplicate = { ...anomaly, id: '2', excludedTypes: [] }
  assert.throws(() => parseConfig(serializeConfig({ rules: [anomaly, duplicate] })), /异动报警规则重复/)
})

test('old versions are rejected before applying any module locally or remotely', () => {
  const text = JSON.stringify({ version: 1, theme: 'dark', watchlist: [stock] })
  assert.throws(() => parseConfig(text), /配置版本过旧/)
  assert.throws(() => receivedConfig(text, ['theme']), /配置版本过旧/)
})

test('invalid documents and malformed modules reject the whole import', () => {
  for (const text of ['{', 'null', '[]', '{}', '{"version":2}', '{"version":3,"theme":"system"}']) {
    assert.throws(() => parseConfig(text), Error)
  }
  for (const invalid of [
    { theme: 'constructor' }, { layout: 'wide' }, { watchlist: null }, { watchlist: [stock.symbol, stock.symbol] }, { watchlist: ['bj920001'] },
    { watchlist: ['sh600000&x'] }, { watchlist: [stock] },
    { rules: [null] }, { speech: { voice: true, speed: 3 } },
    { stockIndicators: { ma: 'false', bbi: true } },
  ]) assert.throws(() => parseConfig(JSON.stringify({ version: 2, theme: 'dark', ...invalid })), Error)
  for (const change of [
    { kind: 'unknown' }, { threshold: 0 }, { minutes: 61 }, { minutes: 2.5 }, { enabled: 1 },
    { symbol: 'funding' }, { kind: 'flip', symbol: '*' }, { kind: 'newHigh', symbol: '*' },
    { kind: 'flow' }, { symbol: 'sh999999' },
    { kind: 'flip', symbol: 'up' }, { kind: 'newHigh', symbol: 'breadth' },
  ]) assert.throws(() => parseConfig(JSON.stringify({ version: 2, rules: [{ ...rule, ...change }] })), /报警规则/)
})

test('volume, anomaly and breakout rules require unique symbols per kind', () => {
  const etf = { id: '3', kind: 'etf', symbol: 'sh510300', threshold: 1, minutes: 5, multiplier: 2 }
  const rules = [rule, { ...rule, id: '2', kind: 'fall' }, etf]
  const high = { ...rule, kind: 'newHigh', periods: [5, 10] }
  const flip = { ...rule, kind: 'flip', symbol: 'breadth' }
  assert.throws(() => parseConfig(serializeConfig({ rules: [high, high] })), /突破报警规则重复/)
  assert.throws(() => parseConfig(serializeConfig({ rules: [flip, flip] })), /涨跌报警规则重复/)
  assert.deepEqual(parseConfig(serializeConfig({ rules })).rules.map(item => item.kind), ['rise', 'fall', 'etf'])
  assert.throws(() => parseConfig(serializeConfig({ rules: [...rules, { ...etf, id: '4' }] })), /ETF 的放量规则重复/)
})

test('ETF volume rules reject non-ETF stock codes and accept valid ETF symbols', () => {
  for (const symbol of ['sh600519', 'sz000001', 'sz300750', 'sh999999']) {
    assert.throws(() => parseConfig(JSON.stringify({
      version: 2,
      rules: [{ kind: 'etf', symbol, threshold: 1, minutes: 5, multiplier: 2 }],
    })), /报警规则/)
  }
  for (const symbol of ['sh510300', 'sz159241']) {
    const parsed = parseConfig(JSON.stringify({
      version: 2,
      rules: [{ kind: 'etf', symbol, threshold: 1, minutes: 5, multiplier: 2 }],
    }))
    assert.equal(parsed.rules[0].symbol, symbol)
  }
})

test('resolveConfig fails loudly when catalogs fail to load or lack an imported symbol', async t => {
  const baseDay = Date.parse('2026-12-20T10:00:00+08:00')
  let dayOffset = 0
  t.mock.method(Date, 'now', () => baseDay + dayOffset * 86_400_000)

  // /api/catalog?kind=stock failure rejects instead of falling back to bare 6-digit codes.
  dayOffset++
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  await assert.rejects(
    resolveConfig(parseConfig(JSON.stringify({ version: 2, watchlist: ['sh600000'] }))),
    /无法加载股票名录/,
  )

  // /api/catalog?kind=etf failure rejects instead of falling back to bare 6-digit codes.
  dayOffset++
  t.mock.method(globalThis, 'fetch', async url => url === '/api/catalog?kind=etf'
    ? new Response(null, { status: 503 })
    : Response.json([stock]))
  await assert.rejects(
    resolveConfig(parseConfig(JSON.stringify({ version: 2, watchlist: ['sh510300'] }))),
    /无法加载 ETF 名录/,
  )
  await assert.rejects(
    resolveConfig(parseConfig(JSON.stringify({
      version: 2,
      rules: [{ kind: 'etf', symbol: 'sh510300', threshold: 1, minutes: 5, multiplier: 2 }],
    }))),
    /无法加载 ETF 名录/,
  )

  // Missing stock or ETF in loaded catalogs rejects explicitly.
  dayOffset++
  t.mock.method(globalThis, 'fetch', async url => Response.json(url === '/api/catalog?kind=etf' ? [] : [stock]))
  await assert.rejects(
    resolveConfig(parseConfig(JSON.stringify({ version: 2, watchlist: ['sz000001'] }))),
    /未找到股票 sz000001/,
  )
  await assert.rejects(
    resolveConfig(parseConfig(JSON.stringify({ version: 2, watchlist: ['sh510300'] }))),
    /未找到 ETF sh510300/,
  )
})

test('automatic receipt replaces only permitted modules and validates before applying', () => {
  const text = serializeConfig({
    theme: 'light', layout: 'auto', rules: [], watchlist: [stock],
    hiddenAnomalies: ['主力买入'], speech: { voice: false, speed: 1 }, stockIndicators: { ma: true, bbi: false },
  })
  assert.deepEqual(configModules, ['theme', 'layout', 'watchlist', 'hiddenAnomalies', 'rules', 'speech', 'stockIndicators'])
  assert.deepEqual(receivedConfig(text, configModules), {
    theme: 'light', layout: 'auto', watchlist: [stock.symbol], hiddenAnomalies: ['主力买入'],
    rules: [], speech: { voice: false, speed: 1 }, stockIndicators: { ma: true, bbi: false },
  })
  assert.deepEqual(receivedConfig(text, ['watchlist', 'rules']), { watchlist: [stock.symbol], rules: [] })
  assert.deepEqual(receivedConfig(text, ['theme', 'stockIndicators']), { theme: 'light', stockIndicators: { ma: true, bbi: false } })
  assert.deepEqual(receivedConfig(text, []), {})
  assert.throws(() => receivedConfig('{"version":2,"watchlist":[],"rules":false}', configModules))
})
