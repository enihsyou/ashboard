import assert from 'node:assert/strict'
import test from 'node:test'
import { etfRule } from '../src/etf.ts'
import { preferences } from '../src/preferences.ts'
import { configModules, parseConfig } from '../src/config-transfer.ts'
import { credentialStore } from '../src/config-socket.ts'

test.beforeEach(t => {
  const storage = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
  })
  t.after(() => { delete globalThis.localStorage })
})

test('every module persists in its own versioned envelope, including muted speech and ETF rules', () => {
  const settings = {
    theme: 'light', layout: 'tv', hiddenAnomalies: ['主力买入', '尾盘打压'],
    watchlist: [{ symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }],
    rules: [etfRule('sh510300', '沪深300ETF')], speech: { voice: false, speed: 1.25 },
    stockIndicators: { ma: false, bbi: true },
  }
  assert.equal(preferences.speech.read().voice, true)
  for (const key of configModules) {
    preferences[key].write(settings[key])
    assert.deepEqual(JSON.parse(localStorage.getItem('ashboard:' + key)), { version: key === 'rules' ? 2 : 1, data: settings[key] })
    assert.deepEqual(preferences[key].read(), settings[key])
  }
})

test('local and remote modules reject the same bad data, with local fallback limited to that module', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const invalid = {
    theme: 'sepia', layout: 'wide', hiddenAnomalies: ['主力买入', '主力买入'],
    watchlist: [{ symbol: 'sh510300', name: '沪深300ETF' }],
    rules: [etfRule('sh600000', '浦发银行')], speech: { voice: false, speed: 12 },
    stockIndicators: { ma: 'true', bbi: true },
  }
  for (const [key, data] of Object.entries(invalid)) {
    const fallback = preferences[key].read()
    localStorage.setItem('ashboard:' + key, JSON.stringify({ version: key === 'rules' ? 2 : 1, data }))
    assert.deepEqual(preferences[key].read(), fallback)
    assert.throws(() => parseConfig(JSON.stringify({ version: 4, [key]: data })))
  }
  assert.equal(warn.mock.callCount(), configModules.length)
})

test('invalid storage versions, raw unversioned values and corrupt JSON warn and use defaults', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const key = 'ashboard:theme'
  for (const raw of ['{', '"dark"', '{"version":0,"data":"dark"}', '{"version":"1","data":"light"}']) {
    localStorage.setItem(key, raw)
    assert.equal(preferences.theme.read(), 'system')
  }
  assert.equal(warn.mock.callCount(), 4)
  preferences.theme.write('dark')
  assert.equal(preferences.theme.read(), 'dark')
})

test('watchTemplate persists valid recipes locally and falls back on bad data', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  assert.deepEqual(preferences.watchTemplate.read(), {})
  const recipe = { newHigh: [1, 5], gain: 4, anomaly: false }
  preferences.watchTemplate.write(recipe)
  assert.deepEqual(preferences.watchTemplate.read(), recipe)
  localStorage.setItem('ashboard:watchTemplate', JSON.stringify({ version: 1, data: { gain: -3 } }))
  assert.deepEqual(preferences.watchTemplate.read(), {})
  assert.equal(warn.mock.callCount(), 1)
})

test('screen and sender credentials require 64 hex digits and can be revoked', t => {
  t.mock.method(console, 'warn', () => {})
  const store = credentialStore('test:sender')
  store.write('z'.repeat(64))
  assert.equal(store.read(), '')
  store.write('a'.repeat(64))
  assert.equal(store.read(), 'a'.repeat(64))
  store.remove()
  assert.equal(store.read(), '')
})

test('restricted storage cannot interrupt reading, writing or revoking', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked') } })
  assert.equal(preferences.layout.read(), 'auto')
  preferences.layout.write('tv')
  preferences.layout.remove()
  assert.equal(warn.mock.callCount(), 3)
})
