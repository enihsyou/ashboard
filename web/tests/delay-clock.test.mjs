import assert from 'node:assert/strict'
import test from 'node:test'
import { hongKong } from '../src/index-catalog.ts'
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
  const { sessions } = hongKong
  assert.equal(isMarketDelayed(time('17T11:45:00'), time('17T11:43:00'), sessions), true)
  assert.equal(isMarketDelayed(time('17T13:00:10'), time('17T12:00:00'), sessions), false)
  // 恒生科技 16:00 收盘，16:00 后不再按盘中延迟告警。
  assert.equal(isMarketDelayed(time('17T15:59:00'), time('17T15:57:00'), sessions), true)
  assert.equal(isMarketDelayed(time('17T16:05:00'), time('17T16:00:00'), sessions), false)
})

test('共享检查对齐三秒边界，最后一个订阅退出后停止，重新订阅时重新对齐', async t => {
  const { subscribeMarketCheck } = await import('../src/dashboard-pause.ts')
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const scheduled = t.mock.method(globalThis, 'setTimeout')
  const first = t.mock.fn()
  const second = t.mock.fn()
  const stopFirst = subscribeMarketCheck(first)
  const stopSecond = subscribeMarketCheck(second)
  assert.equal(scheduled.mock.callCount(), 1)
  t.mock.timers.tick(1999)
  assert.equal(first.mock.callCount(), 0)
  t.mock.timers.tick(1)
  assert.equal(first.mock.callCount(), 1)
  assert.equal(second.mock.callCount(), 1)
  stopFirst()
  t.mock.timers.tick(3000)
  assert.equal(first.mock.callCount(), 1)
  assert.equal(second.mock.callCount(), 2)
  stopSecond()
  t.mock.timers.tick(4000)
  assert.equal(scheduled.mock.callCount(), 3)
  const stop = subscribeMarketCheck(second)
  t.mock.timers.tick(2000)
  assert.equal(second.mock.callCount(), 3)
  stop()
})
