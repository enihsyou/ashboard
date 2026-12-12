import assert from 'node:assert/strict'
import test from 'node:test'
import { marketSession } from '../src/market-session.ts'

test('market status follows Shanghai time and trading session boundaries', () => {
  const cases = [
    ['09:14:59', '待开盘'], ['09:15:00', '开盘集合竞价'],
    ['09:24:59', '开盘集合竞价'], ['09:25:00', '待开盘'],
    ['09:30:00', '交易中'], ['11:30:00', '午间休市'],
    ['13:00:00', '交易中'], ['14:57:00', '收盘集合竞价'],
    ['15:00:00', '休市'],
  ]
  for (const [time, label] of cases) {
    assert.equal(marketSession(new Date(`2026-12-11T${time}+08:00`)).label, label, time)
  }
  assert.equal(marketSession(new Date('2026-12-12T09:15:00+08:00')).label, '休市')
})
