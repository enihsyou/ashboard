import assert from 'node:assert/strict'
import test from 'node:test'
import { displayRows, dragBox, plotCell, selectedArea, wheelArea } from '../src/charts/profile-viewport.ts'
import { intraday, slotLabel } from '../src/charts/profile-intraday.ts'
import { priceBands, priceHistory } from '../src/charts/price-profile.ts'

function day(date, cells, state = 'ready') {
  return { date, cells, state, close: null }
}

test('分价成交按市场日保留缺列，近五日不向前补，最大日并列取最近一天', () => {
  const history = priceHistory([
    day('2026-12-17', { 418: { 0: 10, 1: 90 }, 421: { 49: 1 } }),
    day('2026-12-18', { 418: { 49: 100 }, 421: { 3: 10 } }),
    day('2026-12-21', {}, 'no_bar'), day('2026-12-22', {}, 'missing'),
    day('2026-12-23', {}, 'mismatch'), day('2026-12-24', {}, 'inactive'),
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
  assert.equal(bands.at(1).total, 0)
  assert.deepEqual(bands.at(3), {
    low: 418, volumes: [100, 100, 0, 0, 0, 0, 10], total: 210, active: 3, recent: 10, best: 1, max: 100,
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
      assert.deepEqual(row.volumes, history.days.map(d => intraday(d, row.low, step).reduce((a, b) => a + b)))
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
    '09:25 开盘撮合', '09:30–09:35', '11:25–11:30', '13:00–13:05', '14:55 至收盘撮合前', '15:00 收盘撮合',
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
  assert.deepEqual([-20, 0, 49.9, 50, 100, 130].map(x => plotCell(x, 100, 2)), [0, 0, 0, 1, 1, 1])
})

test('切细价档始终填满同一画布，超出像素时保留成交峰值且不伪造合计', () => {
  const history = priceHistory([day('2026-12-25', { 100: { 1: 8 }, 10000: { 1: 6 }, 10001: { 1: 12 }, 10002: { 1: 3 } })])
  for (const step of history.steps) {
    const bands = priceBands(history, step)
    const { indices, lineAt, rowHeight } = displayRows(bands, 0, bands.count - 1, 320)
    assert.ok(Math.abs(indices.length * rowHeight - 320) < .001)
    assert.ok(indices.length <= 320)
    assert.equal(bands.at(indices[lineAt(bands.index(bands.peak.low))]).total, bands.peak.total)
    indices.forEach((index, i) => assert.equal(lineAt(index), i))
  }
  const fine = priceBands(history, 1)
  assert.deepEqual(displayRows(fine, 1, 4, 320).indices, [1, 2, 3, 4])
})

test('小幅移动保留点击，横拖只选日期，竖拖或从分布条拖动只选价格', () => {
  const start = { x: 60, y: 50, index: 8, day: 4, bar: false }
  const end = { x: 20, y: 90, index: 13, day: 1, bar: false }
  const box = (from, to) => dragBox(from, to, 3, 28, 10)
  assert.equal(box(start, { ...start, x: 65, y: 53 }), undefined)
  assert.deepEqual(box(start, end), { from: { index: 8, day: 1 }, to: { index: 13, day: 4 } })
  assert.deepEqual(box(start, { ...end, y: 54 }), { from: { index: 3, day: 1 }, to: { index: 28, day: 4 } })
  const prices = { from: { index: 8, day: 0 }, to: { index: 13, day: 9 } }
  assert.deepEqual(box(start, { ...end, x: 63 }), prices)
  assert.deepEqual(box({ ...start, bar: true }, end), prices)
})

test('滚轮按指针缩放两轴，分布条仅缩放价格，单格也能逐步退出', () => {
  const bounds = { first: 0, last: 19, low: 400, high: 499 }
  const center = { x: .5, y: .5, inward: true }
  const view = wheelArea(bounds, bounds, 5, center)
  assert.deepEqual(view, { first: 2, last: 17, low: 410, high: 489 })
  assert.deepEqual(wheelArea(view, bounds, 5, { ...center, inward: false }), bounds)
  assert.deepEqual(wheelArea(bounds, bounds, 5, { x: 1, y: 0, inward: true }),
    { first: 4, last: 19, low: 420, high: 499 })
  assert.deepEqual(wheelArea(view, bounds, 5, { y: 1, inward: true }),
    { first: 2, last: 17, low: 410, high: 469 })
  const cell = { first: 19, last: 19, low: 400, high: 404 }
  assert.deepEqual(wheelArea(cell, bounds, 5, center), cell)
  assert.deepEqual(wheelArea(cell, bounds, 5, { ...center, inward: false }),
    { first: 18, last: 19, low: 400, high: 409 })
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
