import assert from 'node:assert/strict'
import test from 'node:test'
import { parseConfig, receivedConfig, serializeConfig, sharedModules } from '../src/config-transfer.ts'

const stock = { symbol: 'sh600000', name: '浦发银行', addedAt: '2026-12-11T03:12:15.000Z' }
const rule = { id: '1', kind: 'rise', symbol: stock.symbol, threshold: 2, minutes: 5, enabled: true }

test('configuration round-trips in readable JSON, including stock order and alert targets', () => {
  const config = {
    theme: 'system', layout: 'tv',
    watchlist: [stock, { symbol: 'sz000001', name: '平安银行' }, { symbol: 'sh510300', name: '沪深300ETF' }],
    hiddenAnomalies: ['主力买入', '其他异动'],
    rules: [
      { ...rule, id: 'breadth', symbol: 'down', kind: 'newLow', threshold: 0, minutes: 1 },
      { ...rule, id: 'fundHigh', symbol: 'sh510300', kind: 'newHigh', threshold: 0, minutes: 1, etfName: '沪深300ETF' },
      { ...rule, id: 'fund', symbol: 'sh510300', kind: 'above', threshold: 4.071, etfName: '沪深300ETF' },
      rule, { ...rule, id: '2', symbol: 'sh000001', kind: 'above', threshold: 3800 },
      { ...rule, id: '3', symbol: '*', kind: 'flow' },
      { ...rule, id: '4', kind: 'anomaly', threshold: 0, enabled: false, excludedTypes: ['高位回落'] },
      { ...rule, id: '5', symbol: 'sz000001', kind: 'anomaly', threshold: 0, enabled: false },
    ],
    speech: { voice: false, speed: 1.25 }, stockIndicators: { ma: true, bbi: false },
  }
  const text = serializeConfig(config)
  assert.equal(JSON.parse(text).version, 1)
  assert.match(text, /浦发银行/)
  assert.deepEqual(parseConfig(text), config)
  for (const [key, value] of Object.entries(config)) {
    const partial = { [key]: value }
    assert.deepEqual(parseConfig(serializeConfig(partial)), partial)
  }
})

test('imported breakout rules use one trading minute and preserve other alert windows', () => {
  const legacyRules = [
    { ...rule, id: 'high', kind: 'newHigh', threshold: 0, minutes: 3 },
    { ...rule, id: 'low', kind: 'newLow', threshold: 0, minutes: 3 },
    rule,
  ]
  const { rules } = receivedConfig(serializeConfig({ rules: legacyRules }), ['rules'])
  assert.deepEqual(rules.map(({ minutes }) => minutes), [1, 1, 5])
})

test('empty lists clear only the specified modules and unrelated properties are ignored', () => {
  assert.deepEqual(parseConfig('{"version":1,"hiddenAnomalies":[]}'), { hiddenAnomalies: [] })
  assert.deepEqual(parseConfig('{"version":1,"watchlist":[],"rules":[],"cache":true}'), { watchlist: [], rules: [] })
  assert.deepEqual(parseConfig('{"version":1,"speech":{"voice":true,"speed":2,"rules":[]}}'),
    { speech: { voice: true, speed: 2 } })
})

test('anomaly filters reject invalid types and duplicate settings for a stock', () => {
  const anomaly = { ...rule, kind: 'anomaly', threshold: 0 }
  for (const labels of [null, '主力买入', ['未知类型'], ['急速下跌', '急速下跌']]) {
    assert.throws(() => parseConfig(serializeConfig({ hiddenAnomalies: labels })), /异动类型/)
    assert.throws(() => parseConfig(serializeConfig({ rules: [{ ...anomaly, excludedTypes: labels }] })), /报警规则/)
  }
  const duplicate = { ...anomaly, id: '2', excludedTypes: [] }
  assert.throws(() => parseConfig(serializeConfig({ rules: [anomaly, duplicate] })), /异动报警规则重复/)
})

test('invalid documents and malformed modules reject the whole import', () => {
  for (const text of ['{', 'null', '[]', '{}', '{"version":1}', '{"version":2,"theme":"system"}']) {
    assert.throws(() => parseConfig(text), Error)
  }
  for (const invalid of [
    { theme: 'constructor' }, { layout: 'wide' }, { watchlist: null }, { watchlist: [stock, stock] }, { watchlist: [{ ...stock, symbol: 'bj920001' }] },
    { watchlist: [{ ...stock, symbol: 'sh600000&x' }] }, { watchlist: [{ ...stock, addedAt: 'bad' }] },
    { rules: [rule, rule] }, { rules: [null] }, { speech: { voice: true, speed: 3 } },
    { stockIndicators: { ma: 'false', bbi: true } },
  ]) assert.throws(() => parseConfig(serializeConfig({ theme: 'dark', ...invalid })), Error)
  for (const change of [
    { kind: 'unknown' }, { threshold: 0 }, { minutes: 61 }, { minutes: 2.5 }, { enabled: 1 },
    { symbol: '*' }, { kind: 'flow' }, { symbol: 'sh999999' }, { id: '' },
  ]) assert.throws(() => parseConfig(serializeConfig({ rules: [{ ...rule, ...change }] })), /报警规则/)
})

test('only ETF and anomaly rules require unique symbols within their own kind', () => {
  const etf = { id: '3', kind: 'etf', symbol: 'sh510300', name: '沪深300ETF', threshold: 1, minutes: 5, multiplier: 2 }
  const rules = [rule, { ...rule, id: '2', kind: 'fall' }, etf]
  assert.deepEqual(parseConfig(serializeConfig({ rules })), { rules })
  assert.throws(() => parseConfig(serializeConfig({ rules: [...rules, { ...etf, id: '4' }] })), /ETF 的放量规则重复/)
})

test('automatic receipt replaces only permitted modules and validates before applying', () => {
  const text = serializeConfig({ theme: 'light', layout: 'auto', rules: [], watchlist: [stock], speech: { voice: false, speed: 1 } })
  assert.deepEqual(receivedConfig(text, sharedModules), { watchlist: [stock], rules: [] })
  assert.deepEqual(receivedConfig(text, ['theme', 'stockIndicators']), { theme: 'light' })
  assert.deepEqual(receivedConfig(text, []), {})
  assert.throws(() => receivedConfig('{"version":1,"watchlist":[],"rules":false}', sharedModules))
})
