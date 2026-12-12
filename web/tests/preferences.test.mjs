import assert from 'node:assert/strict'
import test from 'node:test'
import { preferences } from '../src/preferences.ts'

test('migrates a disabled global anomaly rule only to existing stocks without overrides', () => {
  const storage = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
  })
  try {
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
  } finally {
    delete globalThis.localStorage
  }
})
