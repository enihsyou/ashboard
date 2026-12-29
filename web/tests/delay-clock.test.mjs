import assert from 'node:assert/strict'
import test from 'node:test'
import { marketMeta } from '../src/market/market-meta.ts'
import { isMarketDelayed, marketIndicator, oldestQuoteTimestamp } from '../src/presentation.ts'

const time = value => Date.parse(`2026-12-${value}+08:00`)

test('行情延迟严格超过后端阈值才提示', () => {
  const stamp = time('17T10:00:00')
  const delay = marketMeta.quote_delay_ms
  assert.equal(delay, 120_000)
  assert.equal(isMarketDelayed(stamp + delay, stamp), false)
  assert.equal(isMarketDelayed(stamp + delay + 1, stamp), true)
  try {
    marketMeta.quote_delay_ms = 30_000
    assert.equal(isMarketDelayed(stamp + 30_001, stamp), true)
  } finally {
    marketMeta.quote_delay_ms = delay
  }
})

test('午休前后的交易时间相加，累计超过两分钟才提示', () => {
  const close = time('17T11:30:00')
  assert.equal(isMarketDelayed(time('17T12:30:00'), close - 180_000), false)
  assert.equal(isMarketDelayed(time('17T13:00:01'), close), false)
  const last = time('17T11:29:30')
  assert.equal(isMarketDelayed(time('17T13:01:30'), last), false)
  assert.equal(isMarketDelayed(time('17T13:01:30.001'), last), true)
})

test('周一开盘不把周末算作延迟，漏掉整个周一则周二开盘即提示', () => {
  const friday = time('18T15:00:00')
  assert.equal(isMarketDelayed(time('19T10:00:00'), friday), false)
  assert.equal(isMarketDelayed(time('21T09:32:00'), friday), false)
  assert.equal(isMarketDelayed(time('21T09:32:00.001'), friday), true)
  assert.equal(isMarketDelayed(time('22T09:30:00'), friday), true)
})

test('报价和分时任一落后都要提示，缺少其一时使用另一项', () => {
  const earlier = '2026-12-17T10:00:00+08:00'
  const latest = '2026-12-17T02:03:00Z'
  const oldest = (quote, chart) => oldestQuoteTimestamp({ feed: { as_of: quote }, chart_feed: { as_of: chart } })
  assert.equal(oldest(earlier, latest), earlier)
  assert.equal(oldest(latest, earlier), earlier)
  assert.equal(oldest(undefined, latest), latest)
  assert.equal(oldest(earlier, undefined), earlier)
  assert.equal(marketIndicator(time('17T10:03:00'), undefined, 'CN'), '')
})

test('海外指数使用元数据中的独立时段', () => {
  const sessions = marketMeta.sessions.HK
  assert.equal(isMarketDelayed(time('17T11:45:00'), time('17T11:42:59'), sessions), true)
  assert.equal(isMarketDelayed(time('17T12:10:00'), time('17T12:00:00'), sessions), false)
  assert.equal(isMarketDelayed(time('17T13:01:00'), time('17T11:59:00'), sessions), false)
  assert.equal(isMarketDelayed(time('17T13:01:01'), time('17T11:59:00'), sessions), true)
  assert.equal(isMarketDelayed(time('17T15:59:00'), time('17T15:56:00'), sessions), true)
  assert.equal(isMarketDelayed(time('17T16:05:00'), time('17T16:00:00'), sessions), false)
})

test('共享检查对齐三秒边界，最后一个订阅退出后停止，重新订阅时重新对齐', async t => {
  const { subscribeMarketCheck } = await import('../src/dashboard-view.ts')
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

test('半日市午后和全天休市取代延迟提示，次日自动失效', () => {
  const original = marketMeta.changes
  const stamp = time('24T09:30:00')
  try {
    marketMeta.changes = { HK: { day: '2026-12-24', sessions: [[570, 720]], holiday: '圣诞前夕' } }
    assert.equal(marketIndicator(time('24T09:30:01'), time('23T15:58:00'), 'HK'), 'delayed')
    assert.equal(marketIndicator(time('24T10:00:00'), stamp, 'HK'), 'delayed')
    assert.equal(marketIndicator(time('24T12:00:00'), stamp, 'HK'), '圣诞前夕，12:00 起休市（北京时间）')
    assert.equal(marketIndicator(time('24T13:30:00'), stamp, 'JP'), 'delayed')
    assert.equal(marketIndicator(time('25T13:30:00'), stamp, 'HK'), 'delayed')
    marketMeta.changes = { HK: { day: '2026-12-25', sessions: [], holiday: '圣诞节' } }
    assert.equal(marketIndicator(time('25T13:30:00'), undefined, 'HK'), '圣诞节，全天休市')
    assert.equal(marketIndicator(time('25T11:00:00'), stamp, 'JP'), '')
  } finally {
    marketMeta.changes = original
  }
})
