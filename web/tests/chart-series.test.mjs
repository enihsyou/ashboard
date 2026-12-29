import assert from 'node:assert/strict'
import test from 'node:test'
import { breadthSegments, breadthSeries, distributionAxis } from '../src/charts/breadth-layout.ts'
import { fundingPoints, turnoverChangeAmount, turnoverView } from '../src/charts/capital-series.ts'
import { formatEtfPrice } from '../src/charts/chart-labels.ts'
import { prepareSeries } from '../src/charts/series-layout.ts'

test('涨跌幅分布按档位定位零轴、刻度与统计线，两端溢出档可查看但不画刻度', () => {
  for (const width of [120, 300]) {
    const axis = distributionAxis(23, width)
    const ticks = Array.from({ length: 23 }, (_, i) => i).filter(axis.showTick)
    assert.deepEqual(ticks, width === 120 ? [1, 11, 21] : [1, 6, 11, 16, 21])
    assert.equal(axis.markerX(0), axis.x(axis.center))
    assert.equal(axis.markerX(1.5), axis.x(12.5))
    assert.equal(axis.indexAt(axis.markerX(-50)), 0)
    assert.equal(axis.indexAt(axis.markerX(50)), 22)
    assert.equal(axis.indexAt(0), undefined)
  }
})

test('涨跌平面积图保留午休衔接与缺分钟，家数超出总数时退回折线', () => {
  const points = ['11:30', '13:01', '13:03'].map(time => ({ time, up: 35, down: 55, limit_up: 8 }))
  const stacked = breadthSeries(points, 100, true, true)
  assert.equal(stacked.stacked, true)
  assert.deepEqual(
    stacked.tipSeries.map(item => item.value(points[0])),
    [35, 10, 55, 8, null],
  )
  const { frame } = prepareSeries({ ...stacked, points, preset: 'full', session: 'mainland', format: String }, 245, 120, [])
  const segments = breadthSegments(points, frame)
  assert.equal(segments.length, 2)
  assert.deepEqual(
    segments.map(({ left, right }) => [left, right]),
    [
      [frame.xPosition(119), frame.xPosition(121)],
      [frame.xPosition(122), frame.xPosition(123)],
    ],
  )
  assert.equal(segments[0].up, '121 35 122 35 123 35')
  assert.equal(segments[0].down, '121 45 122 45 123 45')
  const fallback = breadthSeries(points, 80, true, true)
  assert.equal(fallback.stacked, false)
  assert.equal(fallback.domain, undefined)
  assert.deepEqual(
    fallback.series.map(item => item.value(points[0])),
    [35, 55, 8, null],
  )
  assert.deepEqual(breadthSeries(points, 100, false, false).domain, [0, 100])
})

test('成交额只在可比较时切换视图，缺当日行情的分钟仍可查看上日累计额', () => {
  const previous = { time: '11:30', today: null, previous: 125e8, minute: null, minute_change: null }
  const current = { time: '11:29', today: 120e8, previous: 100e8, minute: 5e8, minute_change: -2e8 }
  const amounts = turnoverView([previous], false)
  assert.equal(amounts.comparable, false)
  assert.deepEqual(
    amounts.series.map(item => item.value(previous)),
    [null, 125e8],
  )
  assert.deepEqual(amounts.detail(previous), [])
  const percent = turnoverView([current, previous], false)
  assert.equal(percent.comparable, true)
  assert.equal(percent.format(percent.series[0].value(current)), '+20.00%')
  assert.equal(percent.format(0), '0%')
  assert.deepEqual(percent.detail(previous), [
    { name: '当日', value: '—' },
    { name: '上一交易日', value: '125 亿' },
  ])
  assert.deepEqual(
    percent.detail(current).map(row => row.value),
    ['120 亿', '100 亿', '5 亿', '-2 亿', '+20 亿'],
  )
  assert.equal(turnoverChangeAmount(previous), null)
  assert.deepEqual(turnoverView([current], true).detail(current), percent.detail(current).slice(2))
})

test('资金流只与前一交易分钟比较，ETF 明细与日 K 使用相同精度', () => {
  const points = ['11:30', '13:01', '13:03', '13:04'].map((time, i) => ({ time, main_net: 100 - i }))
  assert.deepEqual(
    fundingPoints(points).map(p => p.minuteChange),
    [null, -1, null, -1],
  )
  assert.equal(formatEtfPrice(2.15), '2.150')
  assert.equal(formatEtfPrice(null), '—')
})
