import assert from 'node:assert/strict'
import test from 'node:test'
import {
  changeThreshold,
  draftError,
  flow,
  initialFields,
  limits,
  quoteGroups,
  ruleDescription,
  rulesForTarget,
  toggleDirection,
  toggleLink,
} from '../src/alerts/alert-rules.ts'

const groups = quoteGroups('stock')
const [price, daily, speed] = groups
const rule = {
  id: 'a',
  kind: 'fall',
  target: { symbol: 'sz000001', name: '平安银行', kind: 'stock' },
  enabled: false,
  threshold: 2,
  minutes: 5,
}

test('编辑、开关和删除用同一条完整说明区分时间窗口、方向和单位', () => {
  assert.deepEqual(ruleDescription(rule, speed), {
    period: '近 5 分钟',
    label: '跌幅 2 %',
    description: '近 5 分钟跌幅 2 %',
  })
  assert.equal(ruleDescription({ ...rule, minutes: 10 }, speed).description, '近 10 分钟跌幅 2 %')
  assert.equal(ruleDescription({ ...rule, kind: 'flow' }, flow).description, '近 5 分钟净流速 2 亿/分钟')
  assert.equal(ruleDescription({ ...rule, kind: 'gain' }, daily).description, '日涨幅 2 %')
  assert.equal(ruleDescription({ ...rule, kind: 'above' }, price).description, '上穿 2 元')
})

test('each target accepts only its own threshold rules and preserves their order', () => {
  const other = { ...rule, target: { ...rule.target, symbol: 'sh600000' } }
  const rules = [rule, other, ...['anomaly', 'etf', 'flow', 'gain', 'above'].map(kind => ({ ...rule, kind }))]
  const rows = rulesForTarget(rules, rule.target.symbol, groups)
  assert.deepEqual(
    rows.map(row => row.group),
    [speed, daily, price],
  )
  assert.equal(rows[0].rule, rule)
  assert.deepEqual(
    rulesForTarget(rules, rule.target.symbol, [flow]).map(row => row.rule.kind),
    ['flow'],
  )
})

test('指数默认列表包含日内新高、多日新低和反转，保留停用状态和规则顺序', () => {
  const target = { symbol: 'sh000001', kind: 'index', name: '上证指数' }
  const high = { target, id: 'high', kind: 'newHigh', enabled: true, threshold: 0, minutes: 1 }
  const low = { ...high, id: 'low', kind: 'newLow', enabled: false, periods: [1, 5] }
  const flip = { ...high, id: 'flip', kind: 'flip' }
  const rows = rulesForTarget([high, rule, low, flip], target.symbol, quoteGroups('index'))
  assert.deepEqual(
    rows.map(row => row.rule),
    [high, low, flip],
  )
  assert.deepEqual(
    rows.map(row => row.label),
    ['日内新高', '日内新低、5日新低', '涨跌反转'],
  )
  assert.ok(rows.every(row => row.group === 'breakout'))
})

test('a new pair shares edits, keeps separate thresholds when unlinked and relinks from the active side', () => {
  let fields = changeThreshold(initialFields(speed), 'rise', '2')
  assert.deepEqual(
    fields.inputs.map(input => input.text),
    ['2', '2'],
  )
  fields = changeThreshold(toggleLink(fields), 'fall', '3')
  assert.deepEqual(
    fields.inputs.map(input => input.text),
    ['2', '3'],
  )
  fields = toggleDirection(fields, 'rise')
  fields = toggleLink(fields)
  assert.deepEqual(
    fields.inputs.map(input => [input.active, input.text]),
    [
      [false, '3'],
      [true, '3'],
    ],
  )
})

test('editing a paired rule exposes only its own threshold and changing direction preserves the value', () => {
  const fields = initialFields(speed, rule)
  assert.equal(fields.mode, 'single')
  assert.deepEqual(fields.inputs, [{ kind: 'fall', text: '2', active: true }])
  assert.deepEqual(changeThreshold(fields, 'rise', fields.inputs[0].text).inputs, [{ kind: 'rise', text: '2', active: true }])
})

test('downward prices stay positive, losses use a negative axis and flow has two draggable limits', () => {
  for (const [kind, expected] of [
    ['below', [[true, 2]]],
    ['above', [[false, 2]]],
    ['fall', [[true, -2]]],
    ['loss', [[true, -2]]],
    [
      'flow',
      [
        [false, 2],
        [true, -2],
      ],
    ],
  ]) {
    const lines = limits({ ...rule, kind })
    assert.deepEqual(
      lines.map(line => [line.down, line.value]),
      expected,
    )
    for (const line of lines) assert.equal(line.value * line.sign, rule.threshold)
  }
})

test('only rolling groups validate the minute window and empty directions cannot be saved', () => {
  const invalid = [{ ...rule, minutes: 61 }]
  assert.ok(draftError(speed, invalid))
  assert.ok(draftError(flow, invalid))
  assert.equal(draftError(daily, invalid), undefined)
  assert.equal(draftError(price, [{ ...rule, threshold: 0 }]), '请输入穿越阈值')
  assert.equal(draftError(speed, []), '请选择报警方向')
})

test('price defaults follow the incoming quote while percent and flow use a zero baseline', () => {
  assert.equal(price.initial(), '')
  assert.equal(price.initial(12.3), '12.30')
  assert.equal(price.axis.baseline, undefined)
  for (const group of [speed, daily, flow]) {
    assert.equal(group.initial(12.3), '1')
    assert.equal(group.axis.baseline, 0)
  }
})
