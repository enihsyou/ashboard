import assert from 'node:assert/strict'
import test from 'node:test'
import { AlertBook } from '../src/alerts/alert-book.ts'
import { seriesPath, timePositions } from '../src/charts/geometry.ts'
import { AlertEngine, previewRule } from '../src/alerts/alert-engine.ts'
import { breakoutAxes, breakoutView, previewAt } from '../src/alerts/breakout-view.ts'
import { marketTargets } from '../src/alerts/target-catalog.ts'

const [funding, breadth] = marketTargets
const date = '2026-12-14'
const toggle = (target, kind, periods) => ({ id: kind, target, kind, periods, enabled: true, threshold: 0, minutes: 1 })

test('an odd breadth total previews the same one-stock crossover the live engine reports', () => {
  const rules = [toggle(breadth, 'flip')]
  const book = new AlertBook(rules, [])
  const active = 5001
  for (const [up, next] of [
    [2500, 2501],
    [2501, 2500],
  ]) {
    const engine = new AlertEngine()
    function snapshot(up, second) {
      const as_of = `${date}T10:00:0${second}+08:00`
      const feed = { state: 'live', as_of }
      return {
        trade_date: date,
        phase: 'open',
        anomalies: { trade_date: date, items: [], feed },
        breadth: { points: [], movers: { up, down: active - up }, flat: 40, feed },
      }
    }
    const initial = snapshot(up, 0)
    const view = breakoutView({ date, target: breadth, breadth: initial.breadth }, rules)
    assert.equal(view.reference, 2500.5)
    assert.equal(view.format(view.reference), '2500.5')
    assert.equal(previewAt(view, up).event, '暂无提醒')
    assert.equal(previewAt(view, next).down, active - next)
    assert.equal(previewAt(view, active + 1).price, active)
    engine.evaluate(book, initial, { now: Date.parse(initial.breadth.feed.as_of) })
    const after = snapshot(next, 1)
    const { immediate } = engine.evaluate(book, after, { now: Date.parse(after.breadth.feed.as_of) })
    assert.equal(immediate[0].notice.speech, previewAt(view, next).event + '！')
  }
})

test('forming candles merge quote and minute extremes without mutating history, longest enabled line wins', () => {
  const target = { symbol: 'sh510300', kind: 'etf', name: '沪深300ETF' }
  const rules = [toggle(target, 'newHigh', [1, 5, 10]), toggle(target, 'flip')]
  const closed = Array.from({ length: 20 }, (_, i) =>
    Object.freeze({
      date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      open: 4,
      close: 4,
      high: 4.01,
      low: 3.95,
    }),
  )
  const source = {
    date,
    target,
    price: 3.99,
    points: [
      { time: '09:30', price: 3.98, high: 3.98, low: 3.98 },
      { time: '09:31', price: 4.01, high: 4.03, low: 3.97 },
    ],
  }
  const view = breakoutView(source, rules, Object.freeze(closed))
  assert.equal(view.candles.length, 20)
  assert.equal(view.candles[0], closed[1])
  assert.deepEqual(view.today, { date, open: 3.98, high: 4.03, low: 3.97, close: 3.99, volume_lots: 0, amount: 0 })
  assert.equal(view.format(view.today.high), '4.030')
  assert.deepEqual(
    view.lines.map(line => [line.label, line.origin]),
    [
      ['10日高', 19],
      ['昨收', 18],
    ],
  )
  assert.equal(previewAt(view, 4.03).event, '由跌转涨')
  assert.equal(previewAt(view, 4.031).event, '10日新高 · 由跌转涨')
  const forming = Object.freeze({ ...view.today, high: 4.01 })
  const update = breakoutView({ ...source, points: [{ time: '09:32', value: 4.05 }] }, rules, [...closed, forming])
  assert.equal(update.today.high, 4.05)
  assert.equal(forming.high, 4.01)
})

test('funding keeps negative extrema in yuan and converts only display values to hundreds of millions', () => {
  const rules = [toggle(funding, 'newHigh'), toggle(funding, 'flip')]
  const points = Object.freeze([{ time: '10:00', value: -1e8 }])
  const view = breakoutView({ target: funding, date, points, price: -2e8 }, rules)
  assert.equal(view.format(view.current), '-2.00')
  assert.deepEqual(
    view.lines.map(line => [line.label, line.price]),
    [
      ['日内高', -1e8],
      ['零轴', 0],
    ],
  )
  assert.equal(previewAt(view, 1e8).event, '日内新高 · 转正')
  const empty = breakoutView({ target: funding, date, points: [] }, rules)
  assert.equal(empty.today, undefined)
  assert.equal(empty.current, undefined)
})

test('alert previews use the chart minute axis across lunch and leave missing samples disconnected', () => {
  const points = ['11:30', '13:01', '13:04'].map((time, i) => ({ time, value: i + 1 }))
  const view = breakoutView({ target: funding, date, points, price: 4, fundingTime: date + 'T13:05:00+08:00' }, [])
  const stock = { kind: 'stock', name: '浦发银行', symbol: 'sh600000' }
  const threshold = previewRule({ ...toggle(stock, 'above'), threshold: 2 }, points)
  function path(samples) {
    const minutes = timePositions(samples, 'CN')
    return seriesPath(
      samples.map(point => point.value),
      i => minutes[i],
      value => value,
      minutes,
    ).path
  }
  assert.equal(path(view.minutes), 'M120.0 1.0L121.0 2.0M124.0 3.0L125.0 4.0')
  assert.equal(path(threshold), 'M120.0 1.0L121.0 2.0M124.0 3.0h0')
})

test('突破预览按实测数字、周期标题及行高预留双侧空间', () => {
  const axes = breakoutAxes(320, { value: { width: 60, height: 16 }, label: { width: 44, height: 18 } })
  assert.deepEqual(axes, { left: 69, right: 196, labelInset: 9, labelSpacing: 21, cursorHeight: 20 })
  assert.equal(breakoutAxes(320, {}).labelSpacing, 17)
})
