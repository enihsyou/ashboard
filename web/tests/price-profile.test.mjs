import assert from 'node:assert/strict'
import test from 'node:test'
import { intraday, priceBands, priceHistory, slotLabel } from '../src/charts/price-profile.ts'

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
