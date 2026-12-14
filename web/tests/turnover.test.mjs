import assert from 'node:assert/strict'
import test from 'node:test'
import { seriesPath, timePositions } from '../src/charts/geometry.ts'
import { forecastTurnover, turnoverByTime, turnoverChangePercent } from '../src/turnover.ts'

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

test('aligns the two turnover series at the morning close before plotting', () => {
  const current = [
    { time: '11:29', today: 108 },
    { time: '13:00', today: 115, minute: 7 },
    { time: '13:01', today: 126 },
  ]
  const previous = [
    { time: '11:29', previous: 100 },
    { time: '11:30', previous: 104 },
    { time: '13:01', previous: 113 },
  ]
  const points = [...turnoverByTime(current, previous).values()]
  assert.deepEqual(points.map(({ time }) => time), ['11:29', '11:30', '13:01'])
  assert.deepEqual(points[1], { time: '11:30', today: 115, previous: 104, minute: 7 })
  const positions = timePositions(points, 'mainland')
  for (const values of [points.map(p => p.today), points.map(p => p.previous), points.map(turnoverChangePercent)]) {
    assert.match(seriesPath(values, i => positions[i], value => value).path, /^M[^ML]+L[^ML]+L[^ML]+$/)
  }
})

test('keeps current minute details when a review carries the previous total in a separate row', () => {
  const current = [
    { time: '11:30', today: 115, previous: null, minute: 7, minute_change: 2 },
    { time: '13:00', today: null, previous: 104, minute: null, minute_change: null },
  ]
  assert.deepEqual([...turnoverByTime(current, []).values()], [{ ...current[0], previous: 104 }])
})
