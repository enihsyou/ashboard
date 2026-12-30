import assert from 'node:assert/strict'
import test from 'node:test'
import { marketMeta } from '../src/market/market-meta.ts'
import { timePositions } from '../src/charts/geometry.ts'
import { plotPresets, sideAxisInsets, sideAxisSamples, sideLabelGap } from '../src/charts/plot-presets.ts'
import { sampleSize } from '../src/charts/svg-text.ts'
import { plotFrame, plotTimeAxis, volumeLayout } from '../src/charts/plot-layout.ts'

test('an explicit overseas axis takes priority and aligns overnight quotes after midnight', () => {
  const axis = plotTimeAxis([], 200, 'CN', {
    sessions: [
      [1380, 1440],
      [1470, 1530],
    ],
    minutes: [30, 90],
  })
  const spark = frame('spark', { axis })
  assert.deepEqual(spark.ticks, axis.ticks)
  assert.match(spark.className, /charts-timed-spark/)
  assert.equal(spark.plotEnd, 86)
  assert.deepEqual(frame('compact', { axis }).ticks, [])
  assert.equal(frame('full', { axis }).plotEnd, 80)
  assert.deepEqual(axis.positions, [60, 120])
  assert.deepEqual(axis.dividers, [60])
  assert.deepEqual(axis.ticks, [
    { minute: 0, time: '23:00' },
    { minute: 120, time: '01:30' },
  ])
})

test('平安夜港股半日市保留全天横轴，午后的区域留白', async () => {
  const original = marketMeta.changes
  try {
    marketMeta.changes = { HK: { day: '2026-12-24', sessions: [[570, 720]], holiday: '平安夜' } }
    const { overseasIndexes } = await import('../src/market/index-catalog.ts?half-day')
    const { sessions } = overseasIndexes.find(index => index.session_key === 'HK')
    const points = [{ time: '09:30' }, { time: '11:59' }, { time: '12:00' }]
    const axis = plotTimeAxis(points, 200, undefined, { sessions, minutes: timePositions(points) })
    assert.deepEqual(axis.positions, [0, 149, 150])
    assert.equal(axis.to, 330)
    assert.equal(axis.ticks.at(-1).time, '16:00')
  } finally {
    marketMeta.changes = original
  }
})

test('narrow Hong Kong charts keep the lunch gap collapsed even without a lunch label', () => {
  const points = [{ time: '12:00' }, { time: '13:00' }]
  const axis = plotTimeAxis(points, 100, 'HK')
  assert.deepEqual(axis.positions, [150, 150])
  assert.deepEqual(axis.dividers, [150])
  assert.deepEqual(
    axis.ticks.map(tick => tick.time),
    ['09:30', '16:00'],
  )
})

test('free time axes use the first and last observation across midnight', () => {
  const axis = plotTimeAxis([{ time: '23:59' }, { time: '00:01' }], 200)
  assert.deepEqual(frame('spark', { axis }).ticks, [])
  assert.deepEqual([axis.from, axis.to], [1439, 1441])
})

function frame(preset, overrides = {}) {
  const axis = plotTimeAxis([], 200, 'CN')
  return plotFrame({
    axis,
    style: plotPresets[preset],
    width: 200,
    height: 100,
    samples: [0, 0.1],
    reference: 0,
    barValues: [],
    bottomValues: [],
    ...overrides,
  })
}

test('charts without a reference extend the domain by 8% of the span at each end', () => {
  for (const preset of ['full', 'spark', 'compact']) {
    const plot = frame(preset, { reference: undefined, samples: [100, 200] })
    assert.ok(Math.abs(plot.y(208) / plot.bottom) < 1e-9)
    assert.ok(Math.abs(plot.y(92) / plot.bottom - 1) < 1e-9)
    assert.deepEqual(plot.gridValues, preset === 'full' ? [208, 150, 92] : [])
  }
  assert.equal(frame('spark', { samples: [0] }).y(0), 50)
})

test('zero axes include zero before padding each excursion by 8% without active bars', () => {
  for (const [samples, low, high] of [
    [[-800, -100], -864, 64],
    [[100, 800], -64, 864],
    [[-200, 600], -216, 648],
    [[0, 0.1], -0.008, 0.108],
  ]) {
    const plot = frame('full', { samples, barValues: [0] })
    assert.ok(Math.abs(plot.y(high) - plot.top) < 1e-9)
    assert.ok(Math.abs(plot.y(low) - plot.bottom) < 1e-9)
    assert.equal(plot.barScale, 0)
  }
})

test('turnover amounts move zero only as far as needed for the difference bars', () => {
  for (const barValues of [
    [-1380, -1600],
    [1380, 1600],
    [-1600, 30],
  ]) {
    const plot = frame('full', {
      height: 594,
      samples: [0, 13500, 14880],
      barValues,
    })
    assert.equal(plot.bottom, 574)
    assert.ok(Math.abs(plot.barZero / plot.bottom - (barValues[0] < 0 ? 0.67 : 0.75)) < 1e-9)
    assert.ok(Math.abs(1600 * plot.barScale - 189.42) < 1e-9)
  }
})

test('turnover percentages adapt zero to one-sided changes and keep the largest bar at 33%', () => {
  for (const sign of [-1, 1]) {
    const plot = frame('full', {
      height: 594,
      samples: [sign, sign * 8],
      barValues: [sign * 1600, sign * 30],
    })
    const fraction = sign < 0 ? 0.25 : 0.75
    assert.ok(Math.abs(plot.barZero / plot.bottom - fraction) < 1e-9)
    assert.ok(Math.abs(1600 * plot.barScale - 189.42) < 1e-9)
  }
})

test('fund flow reserves a quarter above zero and scales both directions to the largest bar', () => {
  const plot = frame('full', { height: 354, samples: [-800, -100], barValues: [75, -143, 20] })
  assert.equal(plot.bottom, 334)
  assert.ok(Math.abs(plot.barZero - 83.5) < 1e-9)
  assert.equal(plot.barZero, plot.y(0))
  assert.equal(plot.gridValues[1], 0)
  assert.equal(plot.gridValues[2], -864)
  assert.equal(Math.round(75 * plot.barScale), 58)
  assert.equal(Math.round(143 * plot.barScale), 110)
})

test('adaptive zero keeps the largest bar at 33% and both directions inside the plot', () => {
  for (const sign of [1, -1]) {
    for (const [up, down] of [
      [10, 5],
      [10, 0],
      [0, 10],
      [5, 5],
    ]) {
      const plot = frame('full', {
        samples: [sign * 800, sign * 100],
        barValues: [up, -down],
        bottomValues: [20],
      })
      const height = plot.bottom - plot.top
      assert.ok(Math.abs((Math.max(up, down) * plot.barScale) / height - 0.33) < 1e-9)
      assert.ok(plot.barZero - up * plot.barScale >= plot.top - 1e-9)
      assert.ok(plot.barZero + down * plot.barScale <= plot.bottom + 1e-9)
      assert.ok(plot.barZero >= height * 0.25 - 1e-9 && plot.barZero <= height * 0.75 + 1e-9)
    }
  }
})

test('momentum uses 33% of the price area excluding labels and the volume strip', () => {
  const plot = frame('full', {
    width: 320,
    height: 390,
    samples: [100, 110],
    reference: 100,
    formatChange: String,
    barValues: [10],
    bottomValues: [20],
  })
  assert.equal(plot.bottom - plot.top, 300)
  assert.ok(Math.abs(plot.barZero - (plot.top + 225)) < 1e-9)
  assert.equal(10 * plot.barScale, 99)
})

test('large charts reserve a volume strip only for data and sparklines overlay volume', () => {
  assert.deepEqual(volumeLayout([null, 0], 100, 'strip'), { stripHeight: 0, scale: 0 })
  const large = frame('full', { bottomValues: [10], reference: undefined })
  assert.ok(large.stripHeight > 0)
  assert.equal(large.y(large.gridValues[0]), large.top)
  assert.equal(large.y(large.gridValues[2]), large.bottom)
  const spark = frame('spark', { bottomValues: [10] })
  assert.equal(spark.bottom, 100)
  assert.equal(spark.volumeScale, 6)
})

test('time labels follow the available session and chart size', () => {
  assert.equal(frame('full').ticks.length, 3)
  assert.deepEqual(frame('spark').ticks, [])
  assert.deepEqual(frame('spark').dividers, [120])
  assert.deepEqual(frame('compact').dividers, [])
  assert.deepEqual(frame('compact', { reference: undefined }).gridValues, [])
})

test('price axes follow the previous close and asymmetric prices regardless of label space', () => {
  for (const width of [209, 210]) {
    const plot = frame('full', { width, formatChange: String, samples: [95, 110], reference: 100, bottomValues: [20] })
    assert.deepEqual(plot.gridValues, [110.8, 100, 94.6])
    assert.ok(Math.abs(plot.y(100) - plot.top - ((plot.bottom - plot.top) * 2) / 3) < 1e-9)
    assert.equal(plot.formatChange, width === 210 ? String : undefined)
  }
})

test('one-sided prices keep yesterday’s close inside the frame with and without momentum', () => {
  for (const sign of [1, -1]) {
    const samples = [4000 + sign * 50, 4000 + sign * 20]
    const price = frame('full', { reference: 4000, samples })
    assert.deepEqual(price.gridValues, sign > 0 ? [4054, 4000, 3996] : [4004, 4000, 3946])
    const bars = frame('full', { reference: 4000, samples, barValues: [-sign * 10] })
    const end = bars.barZero + sign * 10 * bars.barScale
    assert.ok(Math.abs(end - (sign > 0 ? bars.bottom : bars.top)) < 1e-9)
  }
})

test('mixed turnover percentages use both extremes without forcing symmetry', () => {
  const plot = frame('full', { samples: [-5, 2], barValues: [-500, 200] })
  assert.deepEqual(plot.gridValues, [2.16, 0, -5.4])
})

test('turnover labels fit at both edges without adding padding to tall charts', () => {
  const samples = [-7.51, 9.96]
  for (const height of [100, 160, 200, 260, 320]) {
    const options = { height, samples, barValues: [-100, 120] }
    const plot = frame('full', { ...options, extrema: samples })
    assert.ok(plot.y(9.96) >= 9 - 1e-9)
    assert.ok(plot.bottom - plot.y(-7.51) >= 9 - 1e-9)
    if (height === 320) assert.deepEqual(plot.gridValues, frame('full', options).gridValues)
  }
})

test('extra label space keeps one-sided bars inside the frame', () => {
  for (const sign of [-1, 1]) {
    const samples = [sign * 800, sign * 100]
    const plot = frame('full', { samples, extrema: samples, barValues: [-sign * 100] })
    const end = plot.barZero + sign * 100 * plot.barScale
    assert.ok(end >= plot.top && end <= plot.bottom)
    assert.equal(plot.barScale * 100, 0.33 * plot.bottom)
  }
})

test('compact charts keep strokes and markers inside both edges near the previous close', () => {
  const height = 25
  const { markerRadius } = plotPresets.compact
  for (const samples of [
    [9, 10.01],
    [11, 9.99],
  ]) {
    const plot = frame('compact', { height, samples, reference: 10 })
    for (const price of samples) {
      assert.ok(plot.y(price) >= markerRadius - 1e-9)
      assert.ok(plot.y(price) <= height - markerRadius + 1e-9)
    }
  }
})

test('explicit domain locks both edges without padding so breadth lines align with stacked areas', () => {
  const total = 5000
  const plot = frame('full', { reference: undefined, samples: [1200, 3400], domain: [0, total] })
  assert.equal(plot.y(total), plot.top)
  assert.equal(plot.y(0), plot.bottom)
  assert.deepEqual(plot.gridValues, [total, total / 2, 0])
  const down = 1800
  const areaY = plot.bottom - (down * (plot.bottom - plot.top)) / total
  assert.ok(Math.abs(plot.y(down) - areaY) < 1e-9)

  const compact = frame('compact', { height: 25, reference: -10, samples: [10, 4990], extrema: [10, 4990], domain: [0, total] })
  assert.equal(compact.y(total), compact.top)
  assert.equal(compact.y(0), compact.bottom)
  assert.deepEqual(compact.gridValues, [])
})

test('自由时间轴只有一个分钟时只画一次刻度，空数据不生成空标签', () => {
  assert.deepEqual(plotTimeAxis([], 200).ticks, [])
  const axis = plotTimeAxis([{ time: '09:35:00' }, { time: '09:35:30' }], 200)
  assert.deepEqual(axis.ticks, [{ minute: 575, time: '09:35' }])
})

test('指针与曲线共用分钟坐标，区间外吸附端点，缺失分钟不显示明细', () => {
  const points = ['11:29', '11:30', '13:00', '13:03'].map(time => ({ time }))
  const axis = plotTimeAxis(points, 360, 'CN')
  const { indexAt, x, xPosition } = frame('full', { axis, width: 360, formatChange: String })
  assert.equal(indexAt(x(0)), 0)
  assert.equal(indexAt(x(1)), 2)
  assert.equal(indexAt(xPosition(121)), undefined)
  assert.equal(indexAt(xPosition(122)), undefined)
  assert.equal(indexAt(0), 0)
  assert.equal(indexAt(360), 3)
  assert.equal(frame('full').indexAt(10), undefined)
})

test('SVG 样本宽高分别取最大值再向上取整，未显示或缺少样本时保留预设', () => {
  assert.deepEqual(
    sampleSize([
      { width: 41.3, height: 13.7 },
      { width: 51.2, height: 11 },
    ]),
    { width: 52, height: 14 },
  )
  assert.equal(sampleSize([]), undefined)
  assert.equal(sampleSize([{ width: 0, height: 0 }]), undefined)
  assert.equal(sideAxisInsets({ left: { width: 55, height: 14 } }), undefined)
  const plot = frame('full', { width: 320, formatChange: String, sideInsets: sideAxisInsets({}) })
  assert.equal(plot.left, 60)
  assert.equal(plot.right, 320 - 56)
})

test('侧轴按固定五位指数与正负两位涨跌幅预留宽度，实测值覆盖预设', () => {
  assert.deepEqual(sideAxisSamples.left.texts, ['00000.00'])
  assert.deepEqual(sideAxisSamples.right.texts, ['+00.00%', '-00.00%'])
  const left = sampleSize([{ width: 57.2, height: 14 }])
  const right = sampleSize([
    { width: 51.1, height: 14 },
    { width: 52.8, height: 14 },
  ])
  const plot = frame('full', { width: 320, formatChange: String, sideInsets: sideAxisInsets({ left, right }) })
  assert.equal(plot.left, 58 + sideLabelGap)
  assert.equal(plot.right, 320 - 53 - sideLabelGap)
})
