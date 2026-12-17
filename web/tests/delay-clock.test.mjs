import assert from 'node:assert/strict'
import test from 'node:test'
import { isMarketDelayed } from '../src/presentation.ts'

const time = value => Date.parse(`2026-12-${value}+08:00`)

test('午休不计入延迟，前后交易时间合计超过一分钟才提示', () => {
  const close = time('17T11:30:00')
  assert.equal(isMarketDelayed(time('17T13:01:00'), close), false)
  assert.equal(isMarketDelayed(time('17T13:01:00') + 1, close), true)
  assert.equal(isMarketDelayed(time('17T13:00:31'), close - 30_000), true)
  assert.equal(isMarketDelayed(time('17T12:30:00'), close - 120_000), false)
})

test('隔夜和周末不累计，漏掉整个交易日仍提示', () => {
  const friday = time('18T15:00:00')
  assert.equal(isMarketDelayed(time('19T10:00:00'), friday), false)
  assert.equal(isMarketDelayed(time('21T09:31:00'), friday), false)
  assert.equal(isMarketDelayed(time('21T09:31:01'), friday), true)
  assert.equal(isMarketDelayed(time('22T09:30:00'), friday), true)
})

test('海外指数按自身交易时段判断', () => {
  const sessions = [[570, 720], [780, 970]]
  assert.equal(isMarketDelayed(time('17T11:45:00'), time('17T11:43:00'), sessions), true)
  assert.equal(isMarketDelayed(time('17T13:00:10'), time('17T12:00:00'), sessions), false)
})
