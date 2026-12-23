import assert from 'node:assert/strict'
import test from 'node:test'
import { etfRule } from '../src/etf.ts'
import { preferences } from '../src/preferences.ts'

test.beforeEach(t => {
  const storage = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
  })
  t.after(() => { delete globalThis.localStorage })
})

test('speech defaults to enabled and respects a saved mute', () => {
  assert.equal(preferences.alerts.read().voice, true)
  preferences.alerts.write({ voice: false, speed: 1.25, rules: [] })
  assert.equal(preferences.alerts.read().voice, false)
})

test('stored ETF rules keep the global speech setting and drop individual mute flags', () => {
  const rule = etfRule('sh510300', '沪深300ETF华泰柏瑞')
  for (const voice of [true, false]) {
    preferences.alerts.write({ voice, speed: 1.25, rules: [{ ...rule, enabled: false }] })
    assert.deepEqual(preferences.alerts.read(), { voice, speed: 1.25, rules: [rule] })
  }
})

test('anomaly types start fully selected and remember excluded labels', () => {
  assert.deepEqual(preferences.hiddenAnomalies.read(), [])
  preferences.hiddenAnomalies.write(['主力买入', '主力买入', '尾盘打压', '过期类型'])
  assert.deepEqual(preferences.hiddenAnomalies.read(), ['主力买入', '尾盘打压'])
  preferences.hiddenAnomalies.write([])
  assert.deepEqual(preferences.hiddenAnomalies.read(), [])
})

test('saved watchlists retain ETF precision when upgraded from code and name pairs', () => {
  const items = [{ symbol: 'sh510300', name: '沪深300ETF' }, { symbol: 'sz000001', name: '平安银行' }]
  localStorage.setItem('ashboard:watchlist', JSON.stringify(items))
  const upgraded = preferences.watchlist.read()
  assert.deepEqual(upgraded.map(item => item.kind), ['etf', 'stock'])
  preferences.watchlist.write(upgraded)
  assert.deepEqual(preferences.watchlist.read(), upgraded)
})
