import assert from 'node:assert/strict'
import test from 'node:test'
import { marketSession, sessionLabels } from '../src/market/market-session.ts'

test('market status follows Shanghai time and trading session boundaries', () => {
  const cases = [
    ['09:14:59', '待开盘'],
    ['09:15:00', '开盘集合竞价'],
    ['09:24:59', '开盘集合竞价'],
    ['09:25:00', '待开盘'],
    ['09:30:00', '交易中'],
    ['11:30:00', '午间休市'],
    ['13:00:00', '交易中'],
    ['14:57:00', '收盘集合竞价'],
    ['15:00:00', '休市'],
  ]
  for (const [time, label] of cases) {
    const { phase } = marketSession(new Date(`2026-12-11T${time}+08:00`))
    assert.equal(sessionLabels[phase], label, time)
  }
  assert.equal(marketSession(new Date('2026-12-12T09:15:00+08:00')).phase, 'closed')
})

test('集合竞价前后都待开盘，各自倒计时到本段结束', () => {
  for (const time of ['09:14:30', '09:29:30']) {
    assert.deepEqual(marketSession(new Date(`2026-12-11T${time}+08:00`)), {
      phase: 'preOpen',
      warning: { color: 'open', remaining: 30 },
    })
  }
})

test('clock warnings cover the minute before each market transition', () => {
  for (const [before, start, end, color] of [
    ['09:13:59', '09:14:00', '09:15:00', 'open'],
    ['09:23:59', '09:24:00', '09:25:00', 'open'],
    ['09:28:59', '09:29:00', '09:30:00', 'open'],
    ['11:28:59', '11:29:00', '11:30:00', 'close'],
    ['12:58:59', '12:59:00', '13:00:00', 'open'],
    ['14:55:59', '14:56:00', '14:57:00', 'close'],
    ['14:58:59', '14:59:00', '15:00:00', 'close'],
  ]) {
    const at = time => new Date(`2026-12-11T${time}+08:00`)
    assert.equal(marketSession(at(before)).warning, undefined)
    assert.equal(marketSession(at(start)).warning?.remaining, 60)
    assert.equal(marketSession(at(start)).warning?.color, color)
    assert.equal(marketSession(at(end)).warning, undefined)
  }
  assert.equal(marketSession(new Date('2026-12-12T09:29:59+08:00')).warning, undefined)
})
