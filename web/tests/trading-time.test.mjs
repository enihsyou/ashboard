import assert from 'node:assert/strict'
import test from 'node:test'
import { marketMeta } from '../src/market/market-meta.ts'
import { beijingTime, clockMinute, clockSeconds, minutesPerDay } from '../src/market/market-time.ts'
import { barTime, tradingAxis, tradingMinute, tradingSeconds, tradingMs } from '../src/market/trading-time.ts'

test('分时键和带小数秒的异动时刻使用同一北京时间', () => {
  assert.equal(beijingTime(-1), '23:59')
  assert.equal(beijingTime(minutesPerDay), '00:00')
  for (let minute = 0; minute < minutesPerDay; minute++) assert.equal(clockMinute(beijingTime(minute)), minute)
  assert.equal(clockSeconds('09:30:15.123456'), 34215.123456)
  assert.equal(clockMinute('09:30'), 570)
  assert.equal(tradingSeconds('09:30:15'), 15)
  assert.equal(tradingMs('09:30:15.125'), 15_125)
})

test('交易分钟从开盘起算，午休停在上午末点，下午首根分钟线接续', () => {
  assert.equal(clockMinute('13:01:30'), 781)
  assert.equal(tradingMinute('09:29'), 0)
  assert.equal(tradingMinute('09:30'), 0)
  for (const time of ['11:30', '11:30:01', '12:59:59', '13:00']) assert.equal(tradingMinute(time), 120)
  assert.equal(tradingMinute('13:01:30'), 121.5)
  for (let index = 0; index <= 240; index++) assert.equal(tradingMinute(barTime(index)), index)
})

test('采样秒数和报警毫秒保留午休两端的精度，真实缺口仍计时', () => {
  const resume = 13 * 3600
  assert.equal(tradingSeconds(resume + 55) - tradingSeconds('11:29:55'), 60)
  assert.equal(tradingSeconds('13:01:55') - tradingSeconds('11:29:55'), 120)
  assert.equal(tradingMs('13:00:01') - tradingMs('11:29:59'), 2000)
  assert.equal(tradingMs(13 * 60 + 1 / 60_000), 120 * 60_000 + 1)
})

test('港股中午十二点休市，收市竞价停在连续交易终点', () => {
  assert.equal(tradingMinute('11:45', marketMeta.sessions.HK), 135)
  assert.equal(tradingSeconds('12:30:30', marketMeta.sessions.HK), 150 * 60)
  assert.equal(tradingMs('13:00:01', marketMeta.sessions.HK), 150 * 60_000 + 1000)
  assert.equal(tradingMinute('16:10', marketMeta.sessions.HK), 330)
})

test('各市场按日历累计时长，任意交易分钟可反查时刻', () => {
  for (const [key, duration] of Object.entries({ CN: 240, HK: 330, JP: 330, KR: 390, TW: 270 })) {
    const hours = marketMeta.sessions[key]
    assert.equal(tradingAxis(hours).duration, duration)
    for (let index = 0; index <= duration; index++) assert.equal(tradingMinute(barTime(index, hours), hours), index)
  }
})

test('半日、全天休市和多段交易都按传入时段累计', () => {
  assert.equal(tradingMinute('14:00', [marketMeta.sessions.HK[0]]), 150)
  assert.equal(tradingMinute('14:00', []), 0)
  const hours = [
    [540, 600],
    [630, 660],
    [780, 900],
  ]
  assert.deepEqual(tradingAxis(hours).dividers, [60, 90])
  assert.equal(tradingMinute('13:01', hours), 91)
  assert.equal(barTime(90, hours), '11:00')
  assert.equal(barTime(91, hours), '13:01')
})
