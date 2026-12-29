import assert from 'node:assert/strict'
import test from 'node:test'
import { screenshotStorage } from '../scripts/capture-dashboard.mjs'
import {
  clearLegacyConfigs,
  configStorageKey,
  defaultConfig,
  readConfig,
  readLegacyConfigs,
  removeLegacyConfig,
  updateConfig,
  writeConfig,
} from '../src/config/preferences.ts'
import { configModules, configVersion, parseConfig } from '../src/config/config-transfer.ts'
import { marketTargets } from '../src/alerts/target-catalog.ts'
import { credentialStore } from '../src/config/config-socket.ts'

test.beforeEach(t => {
  const storage = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return storage.size
      },
      key: index => [...storage.keys()][index] ?? null,
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
  })
  t.after(() => {
    delete globalThis.localStorage
  })
})

test('截图页独立加载主题、布局和示例自选股，不继承用户配置', () => {
  const storage = screenshotStorage({ layout: 'tv', theme: 'dark', watchlist: true })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  const config = readConfig()
  assert.equal(config.layout, 'tv')
  assert.equal(config.theme, 'dark')
  assert.equal(config.speech.voice, false)
  assert.deepEqual(
    config.watchlist.map(item => item.symbol),
    ['sh600519', 'sz000001'],
  )
  updateConfig({ theme: 'light' })
  assert.equal(readConfig().theme, 'light')
  const next = screenshotStorage({ layout: 'auto', theme: 'dark' })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: next })
  assert.equal(readConfig().theme, 'dark')
  assert.deepEqual(readConfig().watchlist, [])
})

test('all config modules persist in one versioned JSON key matching the export contract', () => {
  const settings = {
    theme: 'light',
    layout: 'tv',
    hiddenAnomalies: ['主力买入', '尾盘打压'],
    marketAnomalies: { enabled: true, types: ['封涨停板', '封跌停板'], cooldownMinutes: 30, etfVoice: false, waveVoice: false },
    watchlist: [{ symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }],
    rules: [],
    watchTemplate: { newHigh: [1, 5], gain: 4, anomaly: false },
    speech: { voice: false, speed: 1.25 },
    stockIndicators: { ma: false, bbi: true },
  }
  assert.equal(readConfig().speech.voice, true)
  writeConfig(settings)
  const raw = localStorage.getItem(configStorageKey)
  assert.equal(configStorageKey, `ashboard:config:v${configVersion}`)
  assert.deepEqual(JSON.parse(raw), { version: configVersion, ...settings })
  assert.deepEqual(parseConfig(raw), settings)
  assert.deepEqual(readConfig(), settings)

  updateConfig({ theme: 'dark' })
  assert.equal(readConfig().theme, 'dark')
  assert.deepEqual(readConfig().watchTemplate, settings.watchTemplate)
})

test('本地旧名称不导致整个报警模块回退，重新保存时采用当前名称', () => {
  const target = marketTargets[0]
  const flow = { target: { ...target, name: '大盘资金流向' }, id: 'flow', kind: 'flow', enabled: true, minutes: 5, threshold: 2 }
  localStorage.setItem(configStorageKey, JSON.stringify({ version: configVersion, rules: [flow] }))
  assert.deepEqual(readConfig().rules, [{ ...flow, target }])
  updateConfig({ layout: 'tv' })
  assert.deepEqual(JSON.parse(localStorage.getItem(configStorageKey)).rules, [{ ...flow, target }])
})

test('local v5 keeps ETF watchlist and price rules but drops former volume rules on next write', () => {
  const fund = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
  const price = { target: fund, id: 'price', kind: 'above', enabled: true, minutes: 1, threshold: 4 }
  localStorage.setItem(
    configStorageKey,
    JSON.stringify({
      version: 5,
      watchlist: [fund],
      rules: [{ kind: 'etf', target: fund, id: 'volume' }, price],
    }),
  )
  const config = readConfig()
  assert.equal(config.marketAnomalies.etfVoice, true)
  assert.deepEqual(config.watchlist, [fund])
  assert.deepEqual(config.rules, [price])
  updateConfig({ marketAnomalies: { ...config.marketAnomalies, etfVoice: false } })
  assert.deepEqual(JSON.parse(localStorage.getItem(configStorageKey)).rules, [price])
  assert.equal(readConfig().marketAnomalies.etfVoice, false)
})

test('local and remote modules reject the same bad data, with local fallback limited to that module', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const invalid = {
    theme: 'sepia',
    layout: 'wide',
    hiddenAnomalies: ['主力买入', '主力买入'],
    marketAnomalies: { enabled: true, types: ['封涨停板'], cooldownMinutes: 10 },
    watchlist: [{ symbol: 'sh510300', name: '沪深300ETF' }],
    rules: [{ kind: 'bad' }],
    watchTemplate: { gain: -3 },
    speech: { voice: false, speed: 12 },
    stockIndicators: { ma: 'true', bbi: true },
  }
  for (const [key, data] of Object.entries(invalid)) {
    localStorage.setItem(
      configStorageKey,
      JSON.stringify({
        version: configVersion,
        ...defaultConfig,
        theme: 'dark',
        [key]: data,
      }),
    )
    const loaded = readConfig()
    assert.deepEqual(loaded[key], defaultConfig[key])
    if (key !== 'theme') assert.equal(loaded.theme, 'dark')
    assert.throws(() => parseConfig(JSON.stringify({ version: configVersion, [key]: data })))
  }
  assert.equal(warn.mock.callCount(), configModules.length)
})

test('invalid storage versions, raw unversioned values and corrupt JSON warn and use defaults', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  for (const raw of ['{', '"dark"', '{"version":0,"theme":"dark"}', '{"version":"5","theme":"light"}']) {
    localStorage.setItem(configStorageKey, raw)
    assert.deepEqual(readConfig(), defaultConfig)
  }
  assert.equal(warn.mock.callCount(), 4)
  updateConfig({ theme: 'dark' })
  assert.equal(readConfig().theme, 'dark')
})

test('upgrading from an older version inherits valid modules and preserves older keys for manual cleanup', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const legacyV3 = JSON.stringify({ version: 3, theme: 'light' })
  const legacyV4 = JSON.stringify({
    version: 4,
    theme: 'dark',
    layout: 'tv',
    watchlist: [{ symbol: 'sh600519', name: '贵州茅台', kind: 'stock' }],
    rules: [
      {
        id: 'old-up',
        kind: 'newHigh',
        target: { symbol: 'up', name: '上涨家数', kind: 'breadth' },
        threshold: 0,
        minutes: 1,
        enabled: true,
      },
    ],
    speech: { voice: false, speed: 1.5 },
  })
  localStorage.setItem('ashboard:config:v3', legacyV3)
  localStorage.setItem('ashboard:config:v4', legacyV4)

  const loaded = readConfig()
  assert.equal(loaded.theme, 'dark')
  assert.equal(loaded.layout, 'tv')
  assert.deepEqual(loaded.marketAnomalies, defaultConfig.marketAnomalies)
  assert.deepEqual(loaded.watchlist, [{ symbol: 'sh600519', name: '贵州茅台', kind: 'stock' }])
  assert.deepEqual(loaded.rules, [])
  assert.deepEqual(loaded.watchTemplate, {})
  assert.deepEqual(loaded.speech, { voice: false, speed: 1.5 })
  assert.equal(warn.mock.callCount(), 1)
  assert.ok(localStorage.getItem(configStorageKey))
  assert.equal(localStorage.getItem('ashboard:config:v4'), legacyV4)
  assert.equal(localStorage.getItem('ashboard:config:v3'), legacyV3)

  const legacy = readLegacyConfigs()
  assert.deepEqual(
    legacy.map(item => item.version),
    [4, 3],
  )
  assert.deepEqual(legacy[0].failedModules, ['rules'])
  assert.deepEqual(legacy[0].inheritedModules, ['theme', 'layout', 'watchlist', 'speech'])
  assert.equal(legacy[0].malformed, false)

  removeLegacyConfig('ashboard:config:v4')
  assert.deepEqual(
    readLegacyConfigs().map(item => item.version),
    [3],
  )
  clearLegacyConfigs()
  assert.deepEqual(readLegacyConfigs(), [])
  assert.equal(readConfig().theme, 'dark')
})

test('screen and sender credentials use versioned keys, require 64 hex digits and can be revoked', t => {
  t.mock.method(console, 'warn', () => {})
  const store = credentialStore('test:sender')
  assert.equal(store.key, 'test:sender:v1')
  store.write('z'.repeat(64))
  assert.equal(store.read(), '')
  store.write('a'.repeat(64))
  assert.equal(localStorage.getItem('test:sender:v1') !== null, true)
  assert.equal(store.read(), 'a'.repeat(64))
  store.remove()
  assert.equal(store.read(), '')
})

test('restricted storage cannot interrupt reading, writing or legacy cleanup', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('blocked')
    },
  })
  assert.deepEqual(readConfig(), defaultConfig)
  updateConfig({ layout: 'tv' })
  assert.deepEqual(readLegacyConfigs(), [])
  removeLegacyConfig('ashboard:config:v4')
  clearLegacyConfigs()
  assert.ok(warn.mock.callCount() >= 4)
})
