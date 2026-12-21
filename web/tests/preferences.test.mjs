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

test('intraday anomalies restore with their trade date and ignore invalid stored rows', () => {
  const saved = {
    date: '2026-12-21',
    items: [
      { id: 'intraday-high', symbol: 'sz000001', name: '平安银行', time: '10:00:06',
        kind: 'stock', label: '当日新高', direction: 'up', value: '12.34' },
      { id: 'intraday-low', symbol: 'sh600000', name: '浦发银行', time: '10:00:01',
        kind: 'stock', label: '当日新低', direction: 'down', value: '10.28' },
    ],
  }
  assert.equal(preferences.intradayAnomalies.read(), undefined)
  preferences.intradayAnomalies.write({ ...saved, items: [...saved.items, null, { id: 'unrelated' }] })
  assert.deepEqual(preferences.intradayAnomalies.read(), saved)
  localStorage.setItem('ashboard:intraday-anomalies', '{')
  assert.equal(preferences.intradayAnomalies.read(), undefined)
})
