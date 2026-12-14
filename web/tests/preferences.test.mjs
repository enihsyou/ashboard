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
  assert.equal(preferences.alerts.read([]).voice, true)
  preferences.alerts.write({ voice: false, speed: 1.25, rules: [] })
  assert.equal(preferences.alerts.read([]).voice, false)
})

test('stored ETF rules keep the global speech setting and drop individual mute flags', () => {
  const rule = etfRule('sh510300', '沪深300ETF华泰柏瑞')
  for (const voice of [true, false]) {
    preferences.alerts.write({ voice, speed: 1.25, rules: [{ ...rule, enabled: false }] })
    assert.deepEqual(preferences.alerts.read([]), { voice, speed: 1.25, rules: [rule] })
  }
})

test('migrates a disabled global anomaly rule only to existing stocks without overrides', () => {
  const settings = { voice: true, speed: 1.25 }
  const previousDefault = { id: 'anomaly-*', symbol: '*', kind: 'anomaly', enabled: false, minutes: 1, threshold: 0 }
  const override = { ...previousDefault, id: 'anomaly-sz000001', symbol: 'sz000001', enabled: true }
  const watched = [override, { symbol: 'sh600000' }]
  preferences.alerts.write({ ...settings, rules: [previousDefault, override] })
  const migrated = preferences.alerts.read(watched)
  assert.deepEqual(migrated, {
    ...settings, rules: [override, { ...previousDefault, id: 'anomaly-sh600000', symbol: 'sh600000' }],
  })
  preferences.alerts.write(migrated)
  assert.deepEqual(preferences.alerts.read([...watched, { symbol: 'sh600519' }]), migrated)
})

test('anomaly types start fully selected and remember excluded labels', () => {
  assert.deepEqual(preferences.hiddenAnomalies.read(), [])
  preferences.hiddenAnomalies.write(['主力买入', '主力买入', '尾盘打压', '过期类型'])
  assert.deepEqual(preferences.hiddenAnomalies.read(), ['主力买入', '尾盘打压'])
  preferences.hiddenAnomalies.write([])
  assert.deepEqual(preferences.hiddenAnomalies.read(), [])
})

test('HDR is opt-in and retains brightness and independent targets when switched off', () => {
  assert.equal(preferences.hdr.read().enabled, false)
  assert.equal(preferences.hdr.read().gain, 1)
  const settings = { enabled: true, gain: 8, price: false, bands: true, names: false }
  preferences.hdr.write(settings)
  assert.deepEqual(preferences.hdr.read(), settings)
  preferences.hdr.write({ ...settings, enabled: false })
  assert.deepEqual(preferences.hdr.read(), { ...settings, enabled: false })
  preferences.hdr.write({ ...settings, gain: 99 })
  assert.equal(preferences.hdr.read().enabled, false)
})
