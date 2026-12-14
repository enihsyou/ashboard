import assert from 'node:assert/strict'
import test from 'node:test'
import { anomalyGroups, anomalyLabels, followsAnomaly, icons } from '../src/anomaly-types.ts'

test('each anomaly option has a unique label, an icon and a description', () => {
  assert.equal(new Set(anomalyLabels).size, anomalyLabels.length)
  for (const { options } of anomalyGroups) {
    for (const [label, icon, description] of options) {
      assert.ok(icons[icon] && description)
      assert.ok(followsAnomaly(label, []))
      assert.ok(!followsAnomaly(label, [label]))
    }
  }
})

test('unclassified events follow the other option', () => {
  assert.ok(followsAnomaly('异动类型0xff', ['主力卖出']))
  assert.ok(!followsAnomaly('异动类型0xff', ['其他异动']))
  assert.ok(!followsAnomaly('异动类型0xff', anomalyLabels))
})
