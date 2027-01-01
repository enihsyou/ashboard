import assert from 'node:assert/strict'
import test from 'node:test'
import { pickerCode } from '../src/securities/security-catalog.ts'
import { editedPrice, simulationChoices, stepTime, timeFromParts } from '../src/simulation/control-values.ts'

const at = clock => Date.parse('2026-12-31T' + clock + '+08:00')

test('失焦或取消不提交舍入后的涨跌幅，滚轮沿用原始报价', () => {
  for (const draft of [undefined, '', ' ', 'abc', '9.80234']) assert.equal(editedPrice(draft, 9.80234, 0), undefined)
  assert.equal(editedPrice(undefined, 9.80234, 0.1), 9.80234 + 0.1)
  assert.equal(editedPrice('10.01', 9.8, 0), 10.01)
  assert.equal(editedPrice('-2.01%', 9.8, 0), -2.01)
})

test('模拟时钟按北京时间解析草稿，未输完或越界不提交', () => {
  const now = at('14:01:55')
  assert.equal(timeFromParts(now, ['09', '29', '59']), at('09:29:59'))
  assert.equal(timeFromParts(now, ['0', '0', '0']), at('00:00:00'))
  assert.equal(timeFromParts(now, ['23', '59', '59']), at('23:59:59'))
  for (const input of ['24:00:00', '11:60:00', '11:00:60', '11::05', '11:00:-1']) {
    assert.equal(timeFromParts(now, input.split(':')), undefined)
  }
})

test('滚轮可反向微调草稿，不能早于当前时间，也不能跨日', () => {
  const now = at('09:29:59')
  assert.equal(stepTime(now, now, 1000), at('09:30:00'))
  assert.equal(stepTime(now, at('13:00:00'), -60000), at('12:59:00'))
  assert.equal(stepTime(now, at('23:55:12'), 3600000), at('23:59:59'))
  assert.equal(stepTime(now, now, -60000), now)
  assert.equal(stepTime(now + 1, now, -3600000), now)
})

test('模拟选择器支持亚太指数、境内指数、股票和 ETF，自选不重复', () => {
  const stock = { name: '方正科技', symbol: 'sh600601', kind: 'stock' }
  const etf = { name: '沪深300ETF', symbol: 'sh510300', kind: 'etf' }
  const choices = term => simulationChoices(term, [stock], [stock, etf])
  assert.equal(choices('')[0].name, '全市场')
  assert.ok(choices('').includes(stock))
  assert.equal(choices('n225')[0].symbol, 'N225')
  assert.equal(choices(' 上证指数 ')[0].symbol, 'sh000001')
  assert.equal(pickerCode(choices('sh000001')[0]), '000001')
  assert.equal(pickerCode({ symbol: 'sz399001' }), '399001')
  assert.equal(pickerCode(choices('n225')[0]), 'N225')
  assert.equal(pickerCode({ symbol: 'HZ5017' }), 'HZ5017')
  assert.equal(pickerCode(stock), '600601')
  assert.equal(pickerCode(etf), '510300')
  assert.deepEqual(choices('600601'), [stock])
  assert.deepEqual(choices('方正'), [stock])
  assert.deepEqual(choices('ETF'), [etf])
})
