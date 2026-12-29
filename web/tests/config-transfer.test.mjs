import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import {
  buildMigrationPrompt,
  configModules,
  ConfigVersionError,
  configVersion,
  parseConfig,
  receivedConfig,
  serializeConfig,
} from '../src/config/config-transfer.ts'
import { AlertBook } from '../src/alerts/alert-book.ts'
import { indexTargets, marketTargets } from '../src/alerts/target-catalog.ts'
import { subscriptionPlan } from '../src/market/subscription-plan.ts'

const stock = { symbol: 'sh600000', name: '浦发银行', kind: 'stock' }
const fund = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
const base = { id: 'index', kind: 'above', target: indexTargets[0], threshold: 3800, minutes: 5, enabled: true }
const rise = { ...base, id: 'rise', kind: 'rise', target: stock, threshold: 2 }
const high = { ...rise, id: 'high', kind: 'newHigh', threshold: 0, minutes: 1, periods: [1, 5, 20] }
const anomaly = { ...rise, id: 'anomaly', kind: 'anomaly', threshold: 0, minutes: 1, enabled: false, excludedTypes: ['高位回落'] }
const flip = { ...base, id: 'flip', target: marketTargets[1], kind: 'flip', threshold: 0, minutes: 1 }
const config = {
  theme: 'system',
  layout: 'tv',
  watchlist: [stock, fund],
  hiddenAnomalies: ['主力买入', '大单锁盘'],
  marketAnomalies: { enabled: true, types: ['封涨停板', '封跌停板'], cooldownMinutes: 15, etfVoice: false, waveVoice: false },
  rules: [
    { ...base, id: 'breadth', target: marketTargets[1], kind: 'newLow', threshold: 0, minutes: 1 },
    { ...base, id: 'fund', target: fund, threshold: 4.071 },
    { ...base, id: 'flow', target: marketTargets[0], kind: 'flow', threshold: 2 },
    base,
    rise,
    high,
    flip,
    anomaly,
  ],
  watchTemplate: { newHigh: [1, 5], gain: 4, anomaly: false },
  speech: { voice: false, speed: 1.25 },
  stockIndicators: { ma: true, bbi: false },
}
const document = settings => JSON.stringify({ version: configVersion, ...settings })

test('file and remote imports keep complete rules and security references synchronously without network access', t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected catalog request'))
  const text = serializeConfig(config)
  assert.deepEqual(JSON.parse(text), { version: 5, ...config })
  assert.deepEqual(parseConfig(text), config)
  assert.deepEqual(receivedConfig(text, configModules), config)
  assert.deepEqual(receivedConfig(text, ['marketAnomalies']), { marketAnomalies: config.marketAnomalies })
  const detached = receivedConfig(text, ['rules'])
  assert.deepEqual(detached, { rules: config.rules })
  assert.deepEqual(subscriptionPlan(new AlertBook(detached.rules, [])).symbols, [fund.symbol, stock.symbol])
  assert.equal(fetch.mock.callCount(), 0)
})

test('receiving just the watchlist preserves stock ownership after the last watched stock disappears', () => {
  const { watchlist } = receivedConfig(serializeConfig({ watchlist: [] }), ['watchlist'])
  const rules = [rise, high]
  const plan = subscriptionPlan(new AlertBook(parseConfig(serializeConfig({ rules })).rules, watchlist))
  assert.equal(plan.indexes, false)
  assert.deepEqual(plan.symbols, [stock.symbol])
  assert.deepEqual(plan.book.active, [rise, high])
})

test('all config modules are selectable by default and only permitted modules are replaced', () => {
  const text = serializeConfig(config)
  assert.deepEqual(configModules, Object.keys(config))
  assert.deepEqual(receivedConfig(text, ['theme', 'watchTemplate', 'stockIndicators', 'marketAnomalies']), {
    theme: 'system',
    watchTemplate: config.watchTemplate,
    stockIndicators: config.stockIndicators,
    marketAnomalies: config.marketAnomalies,
  })
  assert.deepEqual(receivedConfig(text, []), {})
  assert.deepEqual(parseConfig(document({ hiddenAnomalies: [], watchlist: [], rules: [], watchTemplate: {} })), {
    hiddenAnomalies: [],
    watchlist: [],
    rules: [],
    watchTemplate: {},
  })
  // Existing v5 backups without marketAnomalies remain valid.
  const withoutMarket = { ...config }
  delete withoutMarket.marketAnomalies
  assert.deepEqual(parseConfig(serializeConfig(withoutMarket)), withoutMarket)
  assert.throws(() => receivedConfig(document({ theme: 'dark', rules: false }), ['theme']), /报警规则/)
  assert.throws(() => receivedConfig(document({ speech: { ...config.speech, rules: [] } }), ['speech']), /语音播报/)
})

test('old, unsupported, malformed and empty documents are rejected before applying any module', () => {
  for (const text of ['{', 'null', '[]', '{}', document({}), document({ extra: true }), document({ version: 4, theme: 'system' })]) {
    assert.throws(() => parseConfig(text), /JSON|配置/)
  }
  const text = document({ version: 2, theme: 'dark', watchlist: [stock.symbol] })
  assert.throws(
    () => parseConfig(text),
    error => error instanceof ConfigVersionError && error.version === 2,
  )
  assert.throws(() => receivedConfig(text, ['theme']), /配置版本/)
})

test('watchlist entries require a matching type and symbol, a name and unique codes', () => {
  for (const watchlist of [
    null,
    [null],
    [stock.symbol],
    [stock, { ...stock, name: '同代码' }],
    [{ ...stock, kind: 'etf' }],
    [{ ...fund, kind: 'stock' }],
    [{ ...stock, kind: 'index' }],
    [{ ...stock, name: '  ' }],
    [{ symbol: stock.symbol, name: stock.name }],
    [{ ...stock, symbol: 'sh600000&x' }],
    [{ ...stock, symbol: 'bj920001' }],
    [{ ...fund, symbol: 'sh500001' }],
  ]) {
    assert.throws(() => parseConfig(document({ watchlist })), /自选关注/)
    assert.throws(() => serializeConfig({ watchlist }), /自选关注/)
  }
})

test('invalid settings, hidden labels and anomaly filters reject the entire config', () => {
  for (const invalid of [
    { theme: 'constructor' },
    { layout: 'wide' },
    { watchTemplate: { gain: -3 } },
    { speech: { voice: 1, speed: 1 } },
    { speech: { voice: true, speed: 3 } },
    { speech: { voice: false, speed: 0.74 } },
    { stockIndicators: { ma: 'false', bbi: true } },
    { marketAnomalies: null },
    { marketAnomalies: { ...config.marketAnomalies, etfVoice: 'true' } },
    { marketAnomalies: { ...config.marketAnomalies, waveVoice: null } },
    { marketAnomalies: { ...config.marketAnomalies, waveVoice: 1 } },
    { marketAnomalies: { enabled: 1, types: [], cooldownMinutes: 15 } },
    { marketAnomalies: { enabled: true, types: ['未知类型'], cooldownMinutes: 15 } },
    { marketAnomalies: { enabled: true, types: ['封涨停板', '封涨停板'], cooldownMinutes: 15 } },
    { marketAnomalies: { enabled: true, types: ['封涨停板'], cooldownMinutes: 10 } },
    { marketAnomalies: { enabled: true, types: [], cooldownMinutes: 15, extra: true } },
  ])
    assert.throws(() => parseConfig(document({ theme: 'dark', ...invalid })), /无效/)
  for (const labels of [null, '主力买入', ['未知类型'], ['其他异动'], ['涨跌停(涨)'], ['急速下跌', '急速下跌']]) {
    assert.throws(() => parseConfig(document({ hiddenAnomalies: labels })), /异动类型/)
    assert.throws(() => parseConfig(document({ rules: [{ ...anomaly, excludedTypes: labels }] })), /报警规则/)
  }
  assert.deepEqual(
    parseConfig(document({ marketAnomalies: { enabled: true, types: ['封涨停板'], cooldownMinutes: null } })).marketAnomalies,
    { enabled: true, types: ['封涨停板'], cooldownMinutes: null, etfVoice: true, waveVoice: true },
  )
})

test('固定标的按类型和代码恢复现名，保留自选证券的名称和规则', () => {
  const rules = [base, flip, { ...base, id: 'flow', kind: 'flow', target: marketTargets[0] }]
  const saved = rules.map(rule => ({ ...rule, target: { ...rule.target, name: '旧名称' } }))
  const text = document({ rules: [...saved, rise] })
  assert.deepEqual(parseConfig(text).rules, [...rules, rise])
  assert.deepEqual(receivedConfig(text, ['rules']).rules, [...rules, rise])
  for (const target of [
    { ...base.target, name: ' ' },
    { ...base.target, name: null },
    { ...base.target, extra: 1 },
    { ...base.target, kind: 'funding' },
    { ...marketTargets[0], kind: 'index' },
  ])
    assert.throws(() => parseConfig(document({ rules: [{ ...base, target }] })), /报警规则/)
})

test('rule validation rejects missing identities, incompatible targets and invalid numeric parameters', () => {
  for (const rule of [
    null,
    { ...rise, target: undefined },
    { ...rise, target: { ...stock, name: ' ' } },
    { ...rise, target: { ...stock, kind: 'etf' } },
    { ...rise, id: '' },
    { ...rise, kind: 'unknown' },
    { ...rise, enabled: 1 },
    { ...rise, enabled: undefined },
    { ...rise, threshold: 0 },
    { ...rise, threshold: Infinity },
    { ...rise, minutes: 61 },
    { ...rise, minutes: 2.5 },
    { ...rise, minutes: 0 },
    { ...rise, multiplier: 1 },
    { ...rise, cache: 'private' },
    { ...rise, periods: [1] },
    { ...base, target: marketTargets[0] },
    { ...base, target: { ...base.target, symbol: 'sh999999' } },
    { ...base, kind: 'flow' },
    { ...base, name: stock.name },
    { ...base, target: fund.symbol },
    { ...flip, target: { symbol: 'up', name: '上涨家数', kind: 'breadth' } },
    { ...flip, periods: [1] },
    { ...high, minutes: 3 },
    { ...high, periods: [] },
    { ...high, periods: [5, 5] },
    { ...high, target: marketTargets[1] },
    { ...high, target: { symbol: 'down', name: '下跌家数', kind: 'breadth' } },
    { ...anomaly, target: fund },
    { ...anomaly, target: base.target },
  ]) {
    assert.throws(() => parseConfig(document({ rules: [rule] })), /报警规则/)
    assert.throws(() => serializeConfig({ rules: [rule] }), /报警规则/)
  }
  assert.throws(() => parseConfig(document({ rules: [rise] }).replace('"threshold":2', '"threshold":1e999')), /报警规则/)
})

test('v5 imports and screen transfers ignore only former volume rules before validation', () => {
  const volume = { kind: 'etf', id: 'volume', target: fund, threshold: 1, minutes: 3, multiplier: 5 }
  const legacy = document({ rules: [volume, ...config.rules, volume], watchlist: [fund] })
  assert.deepEqual(parseConfig(legacy), { rules: config.rules, watchlist: [fund] })
  assert.deepEqual(receivedConfig(legacy, ['rules']), { rules: config.rules })
  assert.throws(() => parseConfig(document({ rules: [volume, { kind: 'bad' }] })), /报警规则/)
})

test('single-target kinds and IDs must be unique while multiple independent thresholds survive', () => {
  for (const rule of [high, { ...high, kind: 'newLow' }, flip, anomaly]) {
    assert.throws(() => parseConfig(document({ rules: [rule, { ...rule, id: 'other' }] })), /报警规则重复/)
  }
  assert.throws(() => serializeConfig({ rules: [base, { ...base, threshold: 4100 }] }), /ID 重复/)
  assert.throws(() => serializeConfig({ rules: [base, { ...base, id: 'other', minutes: 7 }] }), /报警规则重复/)
  const rules = [base, { ...base, id: 'other', threshold: 4100, enabled: false }]
  assert.deepEqual(parseConfig(serializeConfig({ rules })), { rules })
})

test('migration prompt embeds source links for the current ref, failed modules and raw legacy JSON', () => {
  const prompt = buildMigrationPrompt({
    raw: '{"version":4,"rules":[]}',
    sourceVersion: 4,
    failedModules: ['rules'],
    repositoryUrl: 'https://github.com/enihsyou/ashboard/',
    ref: 'abc1234',
  })
  assert.match(prompt, /旧版 ashboard v4 配置转换为当前 v5/)
  assert.match(prompt, /未能自动沿用的模块：报警规则（rules）/)
  const prefix = '- https://github.com/enihsyou/ashboard/blob/abc1234/'
  const files = prompt
    .split('\n')
    .filter(line => line.startsWith(prefix))
    .map(line => line.slice(prefix.length))
  assert.deepEqual(
    files.map(file => file.split('/').at(-1)),
    ['config-transfer.ts', 'config-labels.ts', 'alert-book.ts', 'target-catalog.ts', 'alert-batch.ts'],
  )
  for (const file of files) assert.ok(existsSync(new URL('../../' + file, import.meta.url)), file)
  assert.match(prompt, /https:\/\/github\.com\/enihsyou\/ashboard\/tags/)
  assert.match(prompt, /\{"version":4,"rules":\[\]\}/)
})

test('existing v5 market settings keep muted ETFs when limit waves are introduced', () => {
  const original = { enabled: false, etfVoice: false, cooldownMinutes: 30, types: ['打开跌停'] }
  assert.deepEqual(parseConfig(document({ marketAnomalies: original })).marketAnomalies, { ...original, waveVoice: true })
})

test('v5 transfers merge both wave switches without unmuting either direction', () => {
  const original = { enabled: true, etfVoice: false, cooldownMinutes: 30, types: ['打开跌停'] }
  for (const upperBreakVoice of [true, false]) {
    for (const lowerBreakVoice of [true, false]) {
      const text = document({ marketAnomalies: { ...original, upperBreakVoice, lowerBreakVoice } })
      assert.deepEqual(receivedConfig(text, ['marketAnomalies']).marketAnomalies, {
        ...original,
        waveVoice: upperBreakVoice && lowerBreakVoice,
      })
    }
  }
})
