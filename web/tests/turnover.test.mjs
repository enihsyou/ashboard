import assert from 'node:assert/strict'
import test from 'node:test'
import { forecastTurnover, turnoverChangePercent } from '../src/turnover.ts'

const latest = { time: '10:30', today: 9200e8, previous: 8000e8 }
const previous = new Map([['15:00', { previous: 2e12 }]])

test('projects the latest cumulative amount using the previous session at the same minute', () => {
  assert.equal(forecastTurnover('open', latest, previous), 2.3e12)
  assert.equal(forecastTurnover('break', { time: '11:30', today: 1.2e12, previous: 1e12 }, previous), 2.4e12)
})

test('hides the estimate outside trading and when the closing minute has arrived', () => {
  for (const phase of ['preopen', 'closed', 'unknown', undefined]) {
    assert.equal(forecastTurnover(phase, latest, previous), undefined)
  }
  assert.equal(forecastTurnover('open', { ...latest, time: '15:00' }, previous), undefined)
})

test('requires both a matching minute and a valid previous close', () => {
  assert.equal(forecastTurnover('open', undefined, previous), undefined)
  assert.equal(forecastTurnover('open', latest, new Map([['14:59', { previous: 2e12 }]])), undefined)
  for (const value of [null, 0, 3e12]) {
    assert.equal(forecastTurnover('open', { ...latest, previous: value }, previous), undefined)
  }
})

test('compares cumulative turnover at the same minute and skips missing bases', () => {
  assert.equal(turnoverChangePercent(latest), 15)
  assert.equal(turnoverChangePercent({ ...latest, today: 6000e8 }), -25)
  assert.equal(turnoverChangePercent({ ...latest, today: latest.previous }), 0)
  assert.equal(turnoverChangePercent({ ...latest, today: null }), null)
  assert.equal(turnoverChangePercent({ ...latest, previous: null }), null)
  assert.equal(turnoverChangePercent({ ...latest, previous: 0 }), null)
})
