import assert from 'node:assert/strict'
import test from 'node:test'
import { configModules, parseConfig, receivedConfig, serializeConfig } from '../src/config-transfer.ts'
import { alertSubscriptions, rulesAfterWatchlistReplace } from '../src/alert-subscriptions.ts'
import { etfRule } from '../src/etf.ts'

const stock = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
const fund = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
const volume = etfRule(fund.symbol, fund.name)
const base = { id: 'index', kind: 'above', symbol: 'sh000001', threshold: 3800, minutes: 5, enabled: true }
const rise = { ...base, id: 'rise', kind: 'rise', symbol: stock.symbol, stockName: stock.name, threshold: 2 }
const high = { ...rise, id: 'high', kind: 'newHigh', threshold: 0, minutes: 1, periods: [1, 5, 20] }
const anomaly = { ...rise, id: 'anomaly', kind: 'anomaly', threshold: 0, minutes: 1, enabled: false, excludedTypes: ['高位回落'] }
const flip = { ...base, id: 'flip', symbol: 'breadth', kind: 'flip', threshold: 0, minutes: 1 }
const config = {
  theme: 'system', layout: 'tv', watchlist: [stock, fund], hiddenAnomalies: ['主力买入', '其他异动'],
  rules: [
    { ...base, id: 'breadth', symbol: 'down', kind: 'newLow', threshold: 0, minutes: 1 },
    { ...base, id: 'fund', symbol: fund.symbol, threshold: 4.071, etfName: fund.name },
    { ...base, id: 'flow', symbol: 'funding', kind: 'flow', threshold: 2 },
    base, rise, high, flip, anomaly, volume,
  ],
  speech: { voice: false, speed: 1.25 }, stockIndicators: { ma: true, bbi: false },
}
const document = settings => JSON.stringify({ version: 3, ...settings })

test('file and remote imports keep complete rules and security references synchronously without network access', t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected catalog request'))
  const text = serializeConfig(config)
  assert.deepEqual(JSON.parse(text), { version: 3, ...config })
  assert.deepEqual(parseConfig(text), config)
  assert.deepEqual(receivedConfig(text, configModules), config)
  const detached = receivedConfig(text, ['rules'])
  assert.deepEqual(detached, { rules: config.rules })
  assert.deepEqual(alertSubscriptions(detached.rules, []).symbols, [fund.symbol, stock.symbol])
  assert.equal(fetch.mock.callCount(), 0)
})

test('receiving just the watchlist preserves stock ownership after the last watched stock disappears', () => {
  const { watchlist } = receivedConfig(serializeConfig({ watchlist: [] }), ['watchlist'])
  const rules = rulesAfterWatchlistReplace([rise, high], [stock], watchlist)
  const plan = alertSubscriptions(parseConfig(serializeConfig({ rules })).rules, watchlist)
  assert.equal(plan.indexes, false)
  assert.deepEqual(plan.symbols, [stock.symbol])
  assert.deepEqual(plan.rules, [rise, high])
})

test('all seven modules are selectable by default and only permitted modules are replaced', () => {
  const text = serializeConfig(config)
  assert.deepEqual(configModules, Object.keys(config))
  assert.deepEqual(receivedConfig(text, ['theme', 'stockIndicators']), { theme: 'system', stockIndicators: config.stockIndicators })
  assert.deepEqual(receivedConfig(text, []), {})
  assert.deepEqual(parseConfig(document({ hiddenAnomalies: [], watchlist: [], rules: [] })),
    { hiddenAnomalies: [], watchlist: [], rules: [] })
  assert.throws(() => receivedConfig(document({ theme: 'dark', rules: false }), ['theme']), /报警规则/)
  assert.throws(() => receivedConfig(document({ speech: { ...config.speech, rules: [] } }), ['speech']), /语音播报/)
})

test('old, unsupported, malformed and empty documents are rejected before applying any module', () => {
  for (const text of ['{', 'null', '[]', '{}', document({}), document({ extra: true }), document({ version: 4, theme: 'system' })]) {
    assert.throws(() => parseConfig(text), /JSON|配置/)
  }
  const text = document({ version: 2, theme: 'dark', watchlist: [stock.symbol] })
  assert.throws(() => parseConfig(text), /配置版本/)
  assert.throws(() => receivedConfig(text, ['theme']), /配置版本/)
})

test('watchlist entries require a matching type and symbol, a name and unique codes', () => {
  for (const watchlist of [
    null, [null], [stock.symbol], [stock, { ...stock, name: '同代码' }],
    [{ ...stock, kind: 'etf' }], [{ ...fund, kind: 'stock' }], [{ ...stock, kind: 'index' }],
    [{ ...stock, name: '  ' }], [{ symbol: stock.symbol, name: stock.name }],
    [{ ...stock, symbol: 'sh600000&x' }], [{ ...stock, symbol: 'bj920001' }], [{ ...fund, symbol: 'sh500001' }],
  ]) {
    assert.throws(() => parseConfig(document({ watchlist })), /自选关注/)
    assert.throws(() => serializeConfig({ watchlist }), /自选关注/)
  }
})

test('invalid settings, hidden labels and anomaly filters reject the entire config', () => {
  for (const invalid of [
    { theme: 'constructor' }, { layout: 'wide' }, { speech: { voice: 1, speed: 1 } },
    { speech: { voice: true, speed: 3 } }, { speech: { voice: false, speed: .74 } },
    { stockIndicators: { ma: 'false', bbi: true } },
  ]) assert.throws(() => parseConfig(document({ theme: 'dark', ...invalid })), /无效/)
  for (const labels of [null, '主力买入', ['未知类型'], ['急速下跌', '急速下跌']]) {
    assert.throws(() => parseConfig(document({ hiddenAnomalies: labels })), /异动类型/)
    assert.throws(() => parseConfig(document({ rules: [{ ...anomaly, excludedTypes: labels }] })), /报警规则/)
  }
})

test('rule validation rejects missing identities, incompatible targets and invalid numeric parameters', () => {
  for (const rule of [
    null, { ...rise, stockName: undefined }, { ...rise, stockName: ' ' }, { ...rise, etfName: fund.name },
    { ...rise, id: '' }, { ...rise, kind: 'unknown' }, { ...rise, enabled: 1 }, { ...rise, enabled: undefined },
    { ...rise, threshold: 0 }, { ...rise, threshold: Infinity }, { ...rise, minutes: 61 }, { ...rise, minutes: 2.5 },
    { ...rise, minutes: 0 }, { ...rise, multiplier: 1 }, { ...rise, cache: 'private' }, { ...rise, periods: [1] },
    { ...base, symbol: 'funding' }, { ...base, symbol: 'sh999999' }, { ...base, kind: 'flow' },
    { ...base, stockName: stock.name }, { ...base, symbol: fund.symbol }, { ...flip, symbol: 'up' },
    { ...flip, periods: [1] }, { ...high, minutes: 3 }, { ...high, periods: [] }, { ...high, periods: [5, 5] },
    { ...high, symbol: 'up', stockName: undefined }, { ...high, symbol: 'breadth', stockName: undefined },
    { ...anomaly, symbol: fund.symbol, stockName: undefined, etfName: fund.name },
    { ...anomaly, symbol: base.symbol, stockName: undefined }, { ...volume, name: '' },
    { ...volume, multiplier: 0 }, { ...volume, multiplier: Infinity }, { ...volume, threshold: -1 },
  ]) {
    assert.throws(() => parseConfig(document({ rules: [rule] })), /报警规则/)
    assert.throws(() => serializeConfig({ rules: [rule] }), /报警规则/)
  }
  assert.throws(() => parseConfig(document({ rules: [rise] }).replace('"threshold":2', '"threshold":1e999')), /报警规则/)
})

test('volume rules reject ordinary A shares even when they carry ETF names', () => {
  for (const symbol of ['sh600519', 'sz000001', 'sz300750', 'sh999999']) {
    assert.throws(() => parseConfig(document({ rules: [{ ...volume, symbol }] })), /报警规则/)
  }
  for (const symbol of ['sh510300', 'sz159241']) {
    assert.equal(parseConfig(document({ rules: [{ ...volume, symbol }] })).rules[0].symbol, symbol)
  }
})

test('single-target kinds and IDs must be unique while multiple independent thresholds survive', () => {
  for (const rule of [high, { ...high, kind: 'newLow' }, flip, anomaly, volume]) {
    assert.throws(() => parseConfig(document({ rules: [rule, { ...rule, id: 'other' }] })), /报警规则重复/)
  }
  assert.throws(() => serializeConfig({ rules: [base, { ...base, threshold: 4100 }] }), /ID 重复/)
  const rules = [base, { ...base, id: 'other', threshold: 4100, enabled: false }]
  assert.deepEqual(parseConfig(serializeConfig({ rules })), { rules })
})
