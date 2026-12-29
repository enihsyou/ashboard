import assert from 'node:assert/strict'
import test from 'node:test'
import {
  alertPriorityLevels,
  anomalyGroups,
  anomalyLabels,
  anomalyPriority,
  fallbackAnomalyPriority,
  followsAnomaly,
  icons,
  simulationPresets,
} from '../src/alerts/anomaly-types.ts'

test('自选模拟采用真实异动的优先级，大笔成交保留为通用试听', () => {
  assert.deepEqual(
    simulationPresets.map(({ label }) => anomalyPriority(label)),
    [2, 2, 1, 1, fallbackAnomalyPriority],
  )
})

test('each anomaly option has a unique label, an icon, a description and an ordered priority tier', () => {
  assert.equal(new Set(anomalyLabels).size, anomalyLabels.length)
  assert.deepEqual(
    anomalyGroups.map(group => group.priority),
    [1, 2, 3, 4, 5],
  )
  assert.deepEqual(
    alertPriorityLevels.map(level => level.priority),
    [0, 1, 2, 3, 4, 5],
  )
  for (const { priority, options } of anomalyGroups) {
    for (const [label, icon, description] of options) {
      assert.ok(icons[icon] && description)
      assert.equal(anomalyPriority(label), priority)
      assert.ok(followsAnomaly(label, []))
      assert.ok(!followsAnomaly(label, [label]))
    }
  }
  assert.equal(anomalyPriority('封涨停板'), 1)
  assert.equal(anomalyPriority('逼近涨停'), 2)
  for (const label of ['急速拉升', '急速下跌', '加速拉升', '加速下跌', '撑杆跳高', '平台跳水']) {
    assert.equal(anomalyPriority(label), 2)
  }
  assert.equal(anomalyPriority('盘中强势'), 3)
  assert.equal(anomalyPriority('主力买入'), 4)
  assert.equal(anomalyPriority('大单托盘'), 5)
})

test('unclassified events are omitted from visible options, take lowest priority and fall back unless all types are muted', () => {
  for (const label of ['涨跌停(涨)', '涨跌停(跌)', '竞价异动', '尾盘异动', '其他异动', '异动类型0xff']) {
    assert.ok(!anomalyLabels.includes(label))
    assert.equal(anomalyPriority(label), fallbackAnomalyPriority)
    assert.ok(followsAnomaly(label, []))
    assert.ok(followsAnomaly(label, ['主力卖出']))
    assert.ok(!followsAnomaly(label, anomalyLabels))
  }
})
