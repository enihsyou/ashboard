import { prepareDay, parseProfile, mergeProfile } from '../src/charts/profile-data.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  automaticStep,
  displayRows,
  dragBox,
  fullArea,
  initialCell,
  moveCell,
  plotCell,
  profileAxes,
  selectedArea,
  slotAtOffset,
  slotColumns,
  visibleHistory,
  wheelArea,
  zoomView,
} from '../src/charts/profile-viewport.ts'
import { profileHistory, snapshot } from '../src/analysis-demo/sample.ts'
import { barTicks, dayVolume, displayValue } from '../src/charts/profile-labels.ts'
import {
  profileBars,
  concentration,
  dailyTrace,
  defaultWindows,
  heatScale,
  volumeParts,
  volumeZones,
} from '../src/charts/profile-analysis.ts'
import {
  activeSlots,
  filterDay,
  intraday,
  largeFilterForIndex,
  largeThresholds,
  resetLargeFilter,
  resolveLargeFilter,
  slotLabel,
  snapLargeIndex,
} from '../src/charts/profile-intraday.ts'
import { bandWidths, priceBands, priceHistory } from '../src/charts/price-profile.ts'

function day(date, cells, state = 'ready') {
  const prints = Object.fromEntries(
    Object.entries(cells).map(([price, slots]) => [price, Object.fromEntries(Object.entries(slots).map(([slot, lots]) => [slot, [lots]]))]),
  )
  return prepareDay({ date, cells: prints, state, close: null })
}

test('大额筛选先逐条比较再合档，成交量和成交额同步排除撮合，原始数据不变', () => {
  const first = prepareDay({
    date: '2026-12-24',
    state: 'ready',
    close: 5,
    cells: { 500: { 0: [10000], 1: [1000, 1000, 2000] }, 501: { 1: [2000], 49: [5000] } },
  })
  const second = day('2026-12-25', { 501: { 2: 5000 } })
  const days = [first, second].map(d => filterDay(d, 1000000))
  const amount = priceHistory(days, 'amount')
  const bands = priceBands(amount, 5)
  assert.deepEqual(bands.peak.volumes, [2002000, 2505000])
  assert.equal(intraday(days[0], 500, 5, 'amount')[1], 2002000)
  assert.equal(intraday(days[0], 500, 5)[1], 4000)
  assert.equal(visibleHistory(amount, { first: 1, last: 1 }).total, 2505000)
  assert.deepEqual(profileBars(bands, 'amount').values(bands.peak), [0, 4507000])
  assert.equal(priceHistory(days).total, 9000)
  assert.equal(first.lots, 21000)
  assert.equal(priceHistory([first], 'amount').total, 500 * 14000 + 501 * 7000)
  const none = priceHistory([filterDay(first, 2000000)])
  assert.equal(none.total, 0)
  assert.equal(none.high, 501)
  assert.equal(none.low, 500)
  assert.equal(displayValue('amount', 100000000), '1.00亿元')
})

test('大额筛选只改变入选成交，日均价和日峰值始终取全天，缺数日仍断线', () => {
  const days = [
    day('2026-12-23', { 500: { 1: 1000, 2: 1000 }, 510: { 3: 1500 } }),
    day('2026-12-24', { 515: { 1: 10 } }),
    day('2026-12-25', {}, 'missing'),
  ]
  const filtered = days.map(d => filterDay(d, 600000))
  assert.deepEqual(
    filtered.map(d => d.lots),
    [1500, 0, 0],
  )
  for (const metric of ['volume', 'amount']) {
    const history = priceHistory(filtered, metric)
    assert.equal(history.peak.low, 510)
    assert.deepEqual(dailyTrace(history, 'peak'), [500, 515, undefined])
    assert.deepEqual(dailyTrace(history, 'average'), [days[0].average, 515, undefined])
    assert.deepEqual(dailyTrace(visibleHistory(history, { first: 1, last: 2 }), 'average'), [515, undefined])
  }
})

test('大额筛选在千万以上仍有中间档位，不从一千万直接跳到两千万', () => {
  const prints = [...Array(20).fill(3800), 25000]
  const sample = prepareDay({ date: '2026-12-24', state: 'ready', close: 10, cells: { 1000: { 1: prints } } })
  const { steps, recommended } = largeThresholds([sample])
  assert.equal(recommended, 3800000)
  const high = steps.filter(amount => amount >= 10000000)
  assert.ok(high.includes(15000000))
  assert.ok(high.every((amount, i) => !i || amount <= high[i - 1] * 1.25))
  assert.ok(steps.at(-1) <= 25000000)
})

test('推荐门槛取标的连续交易金额第 95 百分位，忽略撮合与缺失，保留两位有效数字', () => {
  const days = [day('2026-12-25', { 501: { 0: 1000000, 49: 1000000 } }), day('2026-12-26', {}, 'missing')]
  assert.equal(largeThresholds(days), undefined)
  const sample = price =>
    prepareDay({
      date: '2026-12-24',
      state: 'ready',
      close: null,
      cells: { [price]: { 1: Array.from({ length: 20 }, (_, i) => (i + 1) * 100) } },
    })
  const { recommended, steps } = largeThresholds([...days, sample(501)])
  assert.equal(recommended, 950000)
  assert.ok(steps.includes(recommended))
  assert.deepEqual(
    steps,
    [...new Set(steps)].sort((a, b) => a - b),
  )
  assert.equal(largeThresholds([sample(1002)]).recommended, 1900000)
})

test('大额筛选滑块左端默认关闭，推荐点可吸附且不吞掉邻近档位和键盘微调，切换周期保留开关状态', () => {
  const sample = price =>
    prepareDay({
      date: '2026-12-24',
      state: 'ready',
      close: null,
      cells: { [price]: { 1: Array.from({ length: 20 }, (_, i) => (i + 1) * 100) } },
    })
  const first = largeThresholds([sample(501)])
  const second = largeThresholds([sample(1002)])
  assert.deepEqual(resolveLargeFilter({ kind: 'off' }, undefined), {
    max: 1,
    index: 0,
    recommendedIndex: undefined,
    minimum: undefined,
    isRecommended: false,
  })
  const initial = resolveLargeFilter({ kind: 'off' }, first)
  assert.equal(initial.index, 0)
  assert.equal(initial.minimum, undefined)
  assert.equal(initial.isRecommended, false)
  assert.equal(initial.max, first.steps.length)
  assert.equal(first.steps[initial.recommendedIndex - 1], first.recommended)

  const rec = largeFilterForIndex(initial.recommendedIndex, first)
  assert.deepEqual(rec, { kind: 'recommended' })
  assert.equal(resolveLargeFilter(rec, first).isRecommended, true)
  assert.equal(resolveLargeFilter(rec, second).minimum, second.recommended)

  const manualIndex = initial.recommendedIndex - 1
  const manual = largeFilterForIndex(manualIndex, first)
  assert.deepEqual(manual, { kind: 'manual', minimum: first.steps[manualIndex - 1] })
  assert.equal(resolveLargeFilter(manual, first).isRecommended, false)
  assert.equal(resolveLargeFilter(manual, first).index, manualIndex)
  assert.deepEqual(largeFilterForIndex(0, first), { kind: 'off' })
  assert.deepEqual(resetLargeFilter({ kind: 'off' }), { kind: 'off' })
  assert.deepEqual(resetLargeFilter(manual), { kind: 'recommended' })
  assert.deepEqual(resetLargeFilter(rec), { kind: 'recommended' })

  const thumbSize = 14
  const trackWidth = 214
  const travel = trackWidth - thumbSize
  const stepWidth = travel / initial.max
  const recX = thumbSize / 2 + initial.recommendedIndex * stepWidth
  // Pointer within capture radius snaps to recommended even when browser rounds to adjacent step.
  assert.equal(
    snapLargeIndex(manualIndex, recX - stepWidth * 0.7, trackWidth, thumbSize, initial.max, initial.recommendedIndex),
    initial.recommendedIndex,
  )
  assert.equal(
    snapLargeIndex(initial.recommendedIndex + 1, recX + stepWidth * 0.7, trackWidth, thumbSize, initial.max, initial.recommendedIndex),
    initial.recommendedIndex,
  )
  // Exact adjacent steps and the 0 (off) endpoint remain reachable.
  assert.equal(snapLargeIndex(manualIndex, recX - stepWidth, trackWidth, thumbSize, initial.max, initial.recommendedIndex), manualIndex)
  assert.equal(
    snapLargeIndex(initial.recommendedIndex + 1, recX + stepWidth, trackWidth, thumbSize, initial.max, initial.recommendedIndex),
    initial.recommendedIndex + 1,
  )
  assert.equal(snapLargeIndex(0, thumbSize / 2, trackWidth, thumbSize, 10, 1), 0)

  // Recommended equals largest (right endpoint): both multi-step and single-step cases keep 0 as off and max as recommended.
  const uniform = largeThresholds([day('2026-12-24', { 500: { 1: 200 } })])
  const rightEnd = resolveLargeFilter({ kind: 'recommended' }, uniform)
  assert.equal(rightEnd.recommendedIndex, rightEnd.max)
  assert.equal(rightEnd.index, rightEnd.max)
  assert.equal(rightEnd.isRecommended, true)
  const minimal = largeThresholds([day('2026-12-24', { 1: { 1: 1 } })])
  const only = resolveLargeFilter({ kind: 'recommended' }, minimal)
  assert.equal(only.max, 1)
  assert.equal(only.recommendedIndex, 1)
  assert.equal(only.index, 1)
  assert.equal(only.isRecommended, true)
  assert.equal(snapLargeIndex(0, thumbSize / 2, trackWidth, thumbSize, only.max, only.recommendedIndex), 0)
  assert.equal(snapLargeIndex(0, trackWidth - thumbSize / 2 - 4, trackWidth, thumbSize, only.max, only.recommendedIndex), 1)
})

test('分价成交按市场日保留缺列，近五日不向前补，最大日并列取最近一天', () => {
  const history = priceHistory([
    day('2026-12-17', { 418: { 0: 10, 1: 90 }, 421: { 49: 1 } }),
    day('2026-12-18', { 418: { 49: 100 }, 421: { 3: 10 } }),
    day('2026-12-21', {}, 'no_bar'),
    day('2026-12-22', {}, 'missing'),
    day('2026-12-23', {}, 'mismatch'),
    day('2026-12-24', {}, 'inactive'),
    { ...day('2026-12-25', { 418: { 1: 9, 2: 1 }, 421: { 48: 150 } }), close: 4.21 },
  ])
  assert.equal(history.close, 421)
  assert.equal(history.total, 371)
  assert.equal(history.peak.low, 418)
  const bands = priceBands(history, 1)
  assert.equal(bands.count, 4)
  assert.equal(bands.max, 150)
  assert.equal(bands.at(0).low, 421)
  assert.equal(bands.at(0).recent, 150)
  const empty = bands.at(1)
  assert.equal(empty.total, 0)
  assert.deepEqual(
    history.days.map((_, i) => dayVolume(history.days, empty, i)),
    ['0 手', '0 手', '停牌或缺日 K', '缺成交明细', '明细未通过核对', '当日无成交', '0 手'],
  )
  assert.deepEqual(bands.at(3), {
    low: 418,
    volumes: [100, 100, 0, 0, 0, 0, 10],
    total: 210,
    active: 3,
    recent: 10,
    best: 1,
    max: 100,
  })
})

test('合并只改变显示档宽，逐格分时与横条守恒，缩放定位该日成交最多的原价', () => {
  const history = priceHistory([
    day('2026-12-24', { 145016: { 0: 1 }, 151200: { 1: 25, 2: 30 }, 151201: { 1: 10, 49: 5 } }),
    day('2026-12-25', { 151201: { 0: 30 }, 155869: { 49: 60 } }),
  ])
  assert.equal(history.peak.low, 155869)
  assert.equal(history.steps[0], 1)
  const overview = priceBands(history, history.steps.at(-1))
  assert.ok(overview.count <= 40)
  assert.equal(overview.peak.total, 100)
  assert.equal(overview.peak.active, 2)
  assert.equal(overview.focus(overview.peak.low, 0), 151200)
  assert.equal(overview.focus(overview.peak.low, 1), 151201)
  const slots = intraday(history.days[0], overview.peak.low, overview.step)
  assert.equal(slots.length, 50)
  assert.equal(slots[1], 35)
  assert.equal(slots[49], 5)
  for (const step of history.steps) {
    const bands = priceBands(history, step)
    let total = 0
    for (let i = 0; i < bands.count; i++) {
      const row = bands.at(i)
      assert.equal(bands.index(row.low), i)
      if (!row.total) continue
      total += row.total
      assert.deepEqual(
        row.volumes,
        history.days.map(d => intraday(d, row.low, step).reduce((a, b) => a + b)),
      )
    }
    assert.equal(total, history.total)
  }
})

test('无可用数据和仅上市一天的一字板', () => {
  assert.equal(priceHistory([]), undefined)
  assert.equal(priceHistory([day('2026-12-25', {}, 'missing')]), undefined)
  const history = priceHistory([day('2026-12-25', { 500: { 0: 2 } })])
  const bands = priceBands(history, 1)
  assert.equal(bands.count, 1)
  assert.equal(bands.peak.recent, 2)
  assert.equal(bands.peak.best, 0)
})

test('分时标签和开收盘、午休边界一致', () => {
  assert.deepEqual([0, 1, 24, 25, 48, 49].map(slotLabel), [
    '09:25 开盘撮合',
    '09:30–09:35',
    '11:25–11:30',
    '13:00–13:05',
    '14:55 至收盘撮合前',
    '15:00 收盘撮合',
  ])
})

test('矩形框选包含边界整档，反向拖动和连续放大保持原始交易日坐标', () => {
  const history = priceHistory([day('2026-12-25', { 419: { 1: 8 }, 442: { 1: 5 } })])
  const bands = priceBands(history, 5)
  const a = { index: 1, day: 3 }
  const b = { index: 4, day: 1 }
  const expected = { low: 420, high: 439, first: 6, last: 8 }
  assert.deepEqual(selectedArea(bands, a, b, 5), expected)
  assert.deepEqual(selectedArea(bands, b, a, 5), expected)
  assert.deepEqual(selectedArea(bands, a, a), { low: 435, high: 439, first: 3, last: 3 })
  assert.deepEqual(
    [-20, 0, 49.9, 50, 100, 130].map(x => plotCell(x, 100, 2)),
    [0, 0, 0, 1, 1, 1],
  )
})

test('切细价档始终填满同一画布，超出像素时保留成交峰值且不伪造合计', () => {
  const history = priceHistory([day('2026-12-25', { 100: { 1: 8 }, 10000: { 1: 6 }, 10001: { 1: 12 }, 10002: { 1: 3 } })])
  for (const step of history.steps) {
    const bands = priceBands(history, step)
    const { indices, lineAt, rowHeight } = displayRows(bands, 320)
    assert.ok(Math.abs(indices.length * rowHeight - 320) < 0.001)
    assert.ok(indices.length <= 320)
    assert.equal(bands.at(indices[lineAt(bands.index(bands.peak.low))]).total, bands.peak.total)
    indices.forEach((index, i) => assert.equal(lineAt(index), i))
  }
  const fine = priceBands(history, 1, { low: 9998, high: 10001 })
  assert.deepEqual(displayRows(fine, 320).indices, [0, 1, 2, 3])
})

test('小幅移动保留点击，横拖只选日期，竖拖或从分布条拖动只选价格', () => {
  const start = { x: 60, y: 50, index: 8, day: 4, bar: false }
  const end = { x: 20, y: 90, index: 13, day: 1, bar: false }
  const history = priceHistory(Array.from({ length: 10 }, (_, i) => day(String(i), { 400: { 1: 2 }, 428: { 2: 5 } })))
  const bands = priceBands(history, 1)
  const box = (from, to) => dragBox(bands, from, to)
  assert.equal(box(start, { ...start, x: 65, y: 53 }), undefined)
  assert.deepEqual(box(start, end), { from: { index: 8, day: 1 }, to: { index: 13, day: 4 } })
  assert.deepEqual(box(start, { ...end, y: 54 }), { from: { index: 0, day: 1 }, to: { index: 28, day: 4 } })
  const prices = { from: { index: 8, day: 0 }, to: { index: 13, day: 9 } }
  assert.deepEqual(box(start, { ...end, x: 63 }), prices)
  assert.deepEqual(box({ ...start, bar: true }, end), prices)
  assert.deepEqual(dragBox(bands, start, end, 'a'), { from: { index: 0, day: 1 }, to: { index: 28, day: 4 } })
  assert.deepEqual(dragBox(bands, start, start, 'b'), { from: { index: 0, day: 4 }, to: { index: 28, day: 4 } })
})

test('滚轮按指针缩放两轴，分布条仅缩放价格，单格也能逐步退出', () => {
  const bounds = { first: 0, last: 19, low: 400, high: 499 }
  const center = { x: 0.5, y: 0.5, inward: true }
  const view = wheelArea(bounds, bounds, 5, center)
  assert.deepEqual(view, { first: 2, last: 17, low: 410, high: 489 })
  assert.deepEqual(wheelArea(view, bounds, 5, { ...center, inward: false }), bounds)
  assert.deepEqual(wheelArea(bounds, bounds, 5, { x: 1, y: 0, inward: true }), { first: 4, last: 19, low: 420, high: 499 })
  assert.deepEqual(wheelArea(view, bounds, 5, { y: 1, inward: true }), { first: 2, last: 17, low: 410, high: 469 })
  const cell = { first: 19, last: 19, low: 400, high: 404 }
  assert.deepEqual(wheelArea(cell, bounds, 5, center), cell)
  assert.deepEqual(wheelArea(cell, bounds, 5, { ...center, inward: false }), { first: 18, last: 19, low: 400, high: 409 })
})

test('缩放日期保留价格轴留白，局部峰值只统计可见整档', () => {
  const history = priceHistory([day('2026-12-25', { 408: { 1: 99 }, 421: { 1: 40 }, 424: { 1: 5 } })])
  const area = { low: 413, high: 430 }
  const bands = priceBands(history, 5, area)
  assert.equal(bands.count, 5)
  assert.equal(bands.at(0).low, 430)
  assert.equal(bands.at(4).total, 0)
  assert.equal(bands.peak.low, 420)
  assert.equal(bands.peak.total, 45)
  assert.equal(priceBands(history, 1, area).peak.low, 421)
})

test('疏密区只认密集带之间的连续低量区，排除边缘、跳空和过少的样本', () => {
  function zones(values) {
    const cells = Object.fromEntries(values.flatMap((v, i) => (v ? [[400 + i, { 1: v }]] : [])))
    return volumeZones(priceBands(priceHistory([day('2026-12-25', cells)]), 1))
  }
  assert.deepEqual(zones([1, 1, 100, 100, 1, 1, 1, 100, 100, 1, 1]), [
    { low: 407, high: 408, kind: 'dense' },
    { low: 405, high: 405, kind: 'sparse' },
    { low: 402, high: 403, kind: 'dense' },
  ])
  assert.equal(
    zones([1, 100, 100, 1, 1, 0, 1, 1, 100, 100, 1]).some(z => z.kind === 'sparse'),
    false,
  )
  assert.deepEqual(zones([1, 100, 100, 1]), [])
  assert.deepEqual(zones([10, 10, 10, 10, 10]), [])
})

test('联通样本的近期集中倍数、疏密区与两段成交占比使用不同分母', () => {
  const history = profileHistory(snapshot('2026-12-25'))
  const bands = priceBands(history, 1)
  const row = bands.at(bands.index(421))
  assert.equal(history.recent, 5875476)
  assert.equal(concentration(row, history).toFixed(2), '4.02')
  assert.deepEqual(volumeZones(bands), [
    { kind: 'dense', low: 434, high: 435 },
    { kind: 'sparse', low: 427, high: 432 },
    { kind: 'dense', low: 417, high: 425 },
  ])
  const windows = defaultWindows(20)
  assert.deepEqual(windows, { a: { first: 0, last: 14 }, b: { first: 15, last: 19 } })
  for (const view of [bands, priceBands(history, 1, { low: 421, high: 421 })]) {
    const comparison = profileBars(view, 'comparison', windows)
    assert.equal((100 * comparison.a(row)).toFixed(2), '1.93')
    assert.equal((100 * comparison.b(row)).toFixed(2), '25.17')
    assert.equal(comparison.max, comparison.b(row))
    assert.deepEqual(comparison.values(row), [comparison.a(row), comparison.b(row)])
  }
})

test('两段独立选日期，按原价求日均价和日峰值，空日不连线、不生成占比', () => {
  const history = priceHistory([
    day('2026-12-22', { 418: { 1: 1 }, 421: { 1: 3 } }),
    day('2026-12-23', {}, 'missing'),
    day('2026-12-24', { 418: { 1: 3 }, 419: { 1: 4 }, 421: { 1: 5 } }),
  ])
  assert.deepEqual(dailyTrace(history, 'average'), [420.25, undefined, (418 * 3 + 419 * 4 + 421 * 5) / 12])
  assert.deepEqual(dailyTrace(history, 'peak'), [421, undefined, 421])
  const bands = priceBands(history, 5)
  const windows = { a: { first: 2, last: 2 }, b: { first: 1, last: 1 } }
  const comparison = profileBars(bands, 'comparison', windows)
  assert.equal(comparison.a(bands.at(1)), 7 / 12)
  assert.equal(comparison.b(bands.at(1)), undefined)
  assert.equal(concentration(bands.at(1), history), undefined)
  assert.deepEqual(defaultWindows(3), { a: { first: 0, last: 1 }, b: { first: 2, last: 2 } })
})

test('活跃时段按日和合并后的档位去重，不计开收盘撮合，段均手数只用连续交易量', () => {
  const days = [
    day('2026-12-18', { 420: { 0: 200, 1: 10, 2: 20 }, 424: { 2: 30, 49: 400 } }),
    ...Array(4).fill(day('缺列', {}, 'missing')),
    day('2026-12-25', { 420: { 2: 10, 48: 30 }, 425: { 0: 2 } }),
  ]
  const activity = activeSlots(days, 5)
  assert.deepEqual(activity.get(420), { count: 4, recent: 2, lots: 100 })
  assert.deepEqual(activity.get(425), { count: 0, recent: 0, lots: 0 })
  const bands = priceBands(priceHistory(days), 5)
  const scale = profileBars(bands, 'activity')
  assert.equal(scale.max, 4)
  assert.deepEqual(scale.values(bands.at(1)), [2, 2])
  assert.deepEqual(activeSlots(days, 1).get(424), { count: 1, recent: 0, lots: 30 })
})

test('自动缩放的最细档随参考价按万分之一向下取标准档，手选仍能查看分价', () => {
  for (const [price, step] of [
    [1000, 1],
    [10000, 1],
    [19999, 1],
    [20000, 2],
    [50000, 5],
    [140000, 10],
    [200000, 20],
  ]) {
    const widths = bandWidths(price, price + 1, price)
    assert.equal(widths.at(-1), step)
    assert.equal(widths[0], 1)
  }
})

test('增量只拼接匹配的快照，修订时整体替换，打包保留原价与分时成交', () => {
  const buf = new TextEncoder().encode(
    JSON.stringify([{ date: '2026-12-24', close: 4.2, state: 'ready', cells: { 421: { 1: [10] }, 420: { 1: [20], 49: [50] } } }]),
  ).buffer
  const first = parseProfile(buf)
  const later = { days: [day('2026-12-25', { 421: { 1: 30 } })], version: 'recent' }
  const headers = new Headers({ 'X-Profile-Base': 'recent', 'X-Profile-Version': 'full' })
  const merged = mergeProfile(later, first, headers)
  assert.equal(merged.version, 'full')
  assert.deepEqual(
    merged.days.map(d => d.date),
    ['2026-12-24', '2026-12-25'],
  )
  assert.equal(priceHistory(merged.days).total, 110)
  assert.equal(intraday(first[0], 420, 1)[49], 50)
  assert.equal(activeSlots(merged.days, 5).get(420).count, 2)
  assert.throws(() => mergeProfile(merged, first, headers), /版本/)
  assert.deepEqual(mergeProfile(merged, first, new Headers()).days, first)
})

test('缩放价格保留 A/B 选段，缩到单日暂看成交量，逐步退回恢复原分段和占比', () => {
  const history = profileHistory(snapshot('2026-12-25'))
  const bounds = fullArea(history)
  const windows = { a: { first: 2, last: 6 }, b: { first: 11, last: 16 } }
  const original = { windows }
  const crop = zoomView(original, history, { ...bounds, low: 420, high: 421 })
  assert.deepEqual(crop.windows, windows)
  const single = zoomView(crop, history, { ...crop.area, first: 18, last: 18 })
  assert.equal(single.windows, undefined)
  function display(view) {
    const period = visibleHistory(history, view.area)
    const bands = priceBands(period, automaticStep(period, view.area), view.area)
    return { bars: profileBars(bands, 'comparison', view.windows), row: bands.at(bands.index(421)) }
  }
  const { bars, row } = display(single)
  assert.equal(bars.mode, 'volume')
  assert.equal(row.total, 151591)
  assert.deepEqual(bars.values(row), [0, row.total])
  const restored = display(single.previous)
  assert.equal(restored.bars.mode, 'comparison')
  assert.deepEqual(restored.bars.windows, windows)
  const before = display(original)
  assert.deepEqual(restored.bars.values(restored.row), before.bars.values(before.row))
  assert.equal(single.previous.previous, original)
})

test('框选无成交的日期或价档不入历史，价格缩回全幅仍保留当前日期的手选分段', () => {
  const history = priceHistory([
    day('2026-12-23', { 410: { 1: 10 } }),
    day('2026-12-24', {}, 'missing'),
    day('2026-12-25', { 420: { 1: 50 } }),
  ])
  const bounds = fullArea(history)
  const view = { windows: { a: { first: 0, last: 0 }, b: { first: 2, last: 2 } } }
  assert.equal(zoomView(view, history, { ...bounds, first: 1, last: 1 }), view)
  assert.equal(zoomView(view, history, { ...bounds, low: 413, high: 418 }), view)
  assert.equal(zoomView(view, history, { ...bounds, low: 400, high: 425 }), view)
  const zoomed = zoomView(view, history, { ...bounds, low: 416 })
  assert.deepEqual(zoomView(zoomed, history, bounds), view)
})

test('标注定位合档中的峰值，方向键可进空档和缺失日，回车跳到该档成交最多的一天', () => {
  const history = priceHistory([
    day('2026-12-23', { 410: { 1: 5 }, 421: { 1: 15 } }),
    day('2026-12-24', {}, 'missing'),
    day('2026-12-25', { 410: { 1: 50 } }),
  ])
  const bands = priceBands(history, 5)
  const marked = initialCell(bands, { low: 421, high: 423 })
  assert.deepEqual(marked, { index: 0, day: 0 })
  assert.deepEqual(moveCell('ArrowUp', bands, marked), marked)
  const next = moveCell('ArrowRight', bands, marked)
  assert.equal(dayVolume(history.days, bands.at(next.index), next.day), '缺成交明细')
  const gap = moveCell('ArrowDown', bands, next)
  assert.equal(bands.at(gap.index).total, 0)
  const last = moveCell('ArrowDown', bands, gap)
  assert.deepEqual(moveCell('Enter', bands, last), initialCell(bands))
  assert.deepEqual(moveCell('ArrowDown', bands, last), last)
  assert.equal(moveCell('Tab', bands, last), undefined)
})

test('横条刻度随统计方式换算，空档不伪造非零刻度', () => {
  assert.deepEqual(barTicks({ mode: 'volume', max: 9999 }), { middle: 5000, end: '9999 手' })
  assert.deepEqual(barTicks({ mode: 'volume', max: 25300 }), { middle: 1.3, end: '2.5 万手' })
  assert.deepEqual(barTicks({ mode: 'amount', max: 250000000 }), { middle: 1.25, end: '2.5 亿元' })
  assert.deepEqual(barTicks({ mode: 'comparison', max: 0.25167 }), { middle: 12.58, end: '25.17 %' })
  assert.deepEqual(barTicks({ mode: 'activity', max: 4 }), { middle: 2, end: '4 段' })
  assert.deepEqual(barTicks({ mode: 'activity', max: 0 }), { middle: undefined, end: '—' })
})

test('帮助示例和分价热图按可见的最大单格着色，横条区分近 5 日和此前的手数', () => {
  const history = profileHistory(snapshot('2026-12-25'))
  const excerpt = history.rows.filter(row => row.low >= 418 && row.low <= 423)
  for (const rows of [history.rows, excerpt]) {
    const max = Math.max(...rows.flatMap(row => row.volumes))
    const opacity = heatScale(rows)
    assert.equal(opacity(0), 0)
    assert.ok(Math.abs(opacity(max / 4) - 0.57) < 1e-12)
    assert.equal(opacity(max), 1)
  }
  for (const row of history.rows) {
    const recent = row.volumes.slice(-5).reduce((sum, lots) => sum + lots, 0)
    assert.deepEqual(volumeParts(row), [row.total - recent, recent])
  }
})

test('分时成交背景条在典型宽度下严格等距且贴齐边界，指针命中与前景条一致', () => {
  const count = 50
  const typicalWidths = [289, 297, 298, 342, 356, 375, 394, 430, 480, 560, 620, 703, 720, 880, 949, 960, 1006, 1006.8, 1280]
  for (const width of typicalWidths) {
    const columns = slotColumns(width, count)
    assert.ok(columns, `expected integer layout at width ${width}`)
    const { gap, starts, widths } = columns
    const total = Math.floor(width)
    assert.equal(starts.length, count)
    assert.equal(widths.length, count)
    assert.equal(starts[0], 0)
    assert.equal(starts.at(-1) + widths.at(-1), total)
    assert.equal(gap, total >= count * 4 + (count - 1) * 2 ? 2 : 1)
    assert.ok(Math.max(...widths) - Math.min(...widths) <= 1)
    for (let i = 0; i < count; i++) {
      assert.ok(Number.isInteger(starts[i]) && Number.isInteger(widths[i]) && widths[i] >= 1)
      if (i > 0) assert.equal(starts[i] - (starts[i - 1] + widths[i - 1]), gap)
      // Clicking left edge, center, or right edge of every rendered bar selects that exact bar.
      assert.equal(slotAtOffset(starts[i], columns), i)
      assert.equal(slotAtOffset(starts[i] + widths[i] / 2, columns), i)
      assert.equal(slotAtOffset(starts[i] + widths[i] - 0.01, columns), i)
    }
    // Physical gaps stay identical across integer and 1.5x DPRs (including half-pixel centered dialog offsets).
    if (gap === 2) {
      for (const dpr of [1, 1.5, 2, 3]) {
        for (const origin of [0, 0.5]) {
          const physicalGaps = new Set()
          for (let i = 1; i < count; i++) {
            const left = Math.round((origin + starts[i]) * dpr)
            const prevRight = Math.round((origin + starts[i - 1] + widths[i - 1]) * dpr)
            physicalGaps.add(left - prevRight)
          }
          assert.deepEqual([...physicalGaps], [Math.round(gap * dpr)])
        }
      }
    }
    assert.equal(slotAtOffset(-10, columns), 0)
    assert.equal(slotAtOffset(total + 10, columns), count - 1)
  }

  // At 342px (375px mobile dialog), naive plotCell drifts onto slot 0 inside bar 1; slotAtOffset hits bar 1.
  const mobile = slotColumns(342, count)
  assert.equal(plotCell(mobile.starts[1] + 0.2, 342, count), 0)
  assert.equal(slotAtOffset(mobile.starts[1] + 0.2, mobile), 1)

  assert.equal(slotColumns(0, count), undefined)
  assert.equal(slotColumns(49, count), undefined)
  assert.equal(slotColumns(98, count).gap, 0)
  assert.equal(slotColumns(99, count).gap, 1)
})

test('分价轴同时容纳常规刻度和加粗游标，底边随实测行高扩展', () => {
  assert.deepEqual(profileAxes({}), { left: 64, cursorWidth: 42, cursorHeight: 18, bottom: 24 })
  const axes = profileAxes({
    price: { width: 48, height: 14 },
    priceCursor: { width: 55, height: 18 },
    date: { width: 42, height: 19 },
    dateCursor: { width: 40, height: 17 },
  })
  assert.deepEqual(axes, { left: 70, cursorWidth: 50, cursorHeight: 23, bottom: 29 })
})
