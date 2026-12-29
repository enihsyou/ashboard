import assert from 'node:assert/strict'
import test from 'node:test'
import { turnoverView } from '../src/charts/capital-series.ts'
import { seriesPath, timePositions } from '../src/charts/geometry.ts'
import { forecastTurnover, turnoverByTime, turnoverChangePercent } from '../src/market/turnover.ts'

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
    { time: '11:29', total: 108 },
    { time: '11:30', total: 115, minute: 7, minute_change: 2 },
    { time: '13:01', total: 126 },
  ]
  const previous = [
    { time: '11:29', total: 100 },
    { time: '11:30', total: 104 },
    { time: '13:01', total: 113 },
  ]
  const points = [...turnoverByTime(current, previous).values()]
  assert.deepEqual(
    points.map(({ time }) => time),
    ['11:29', '11:30', '13:01'],
  )
  assert.deepEqual(points[1], { time: '11:30', today: 115, previous: 104, minute: 7, minute_change: 2 })
  const positions = timePositions(points, 'mainland')
  for (const values of [points.map(p => p.today), points.map(p => p.previous), points.map(turnoverChangePercent)]) {
    assert.match(
      seriesPath(
        values,
        i => positions[i],
        value => value,
      ).path,
      /^M[^ML]+L[^ML]+L[^ML]+$/,
    )
  }
})

test('only matching minutes supply comparisons and previous-only minutes have no current amount', () => {
  const points = turnoverByTime([{ time: '09:31', total: 50, minute: 50 }], [{ time: '09:32', total: 120 }])
  assert.equal(points.get('09:31').previous, null)
  assert.equal(points.get('09:32').today, null)
  assert.equal(points.get('09:32').minute, null)
})

test('auction turnover is visible before the first minute is comparable', () => {
  const current = [{ time: '09:31', total: 50, minute: 50 }]
  const previous = [
    { time: '09:31', total: 100 },
    { time: '15:00', total: 1000 },
  ]
  for (const time of ['09:26', '09:30', '09:31']) {
    const points = turnoverByTime(current, previous, '2026-12-14T' + time + ':00+08:00')
    const first = points.get('09:31')
    assert.equal(first.today, 50)
    assert.equal(turnoverChangePercent(first), time === '09:31' ? -50 : null)
    assert.equal(forecastTurnover('open', first, points), time === '09:31' ? 500 : undefined)
  }
})

test('模拟和实盘开盘都保持增减幅视图，首分钟结束前不画虚假的零值', () => {
  const previous = [
    { time: '09:31', total: 100 },
    { time: '15:00', total: 1000 },
  ]
  for (const time of ['09:30', '09:31']) {
    const points = [...turnoverByTime([{ time, total: 50 }], previous, '2026-12-14T09:30:00+08:00').values()]
    const percent = turnoverView(points, false)
    assert.equal(percent.format(0), '0%')
    assert.ok(points.every(point => percent.series[0].value(point) === null))
    assert.equal(turnoverView(points, true).series[0].value(points.find(point => point.time === time)), 50)
  }
  const today = [...turnoverByTime([{ time: '09:30', total: 50 }], []).values()]
  assert.equal(turnoverView(today, false).comparable, false)
})
