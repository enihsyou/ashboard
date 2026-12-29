import test from 'node:test'
import assert from 'node:assert/strict'
import { ignoreKey, initialStop, inspectionIndex, nearest } from '../src/keyboard-nav.ts'

test('首次按方向键优先聚焦主图，主图暂无数据时回退到首个可聚焦控件', () => {
  const first = { matches: () => false }
  const plot = { matches: selector => selector === '#mainIndex .charts-plot' }
  assert.equal(initialStop([first, plot]), plot)
  assert.equal(initialStop([first]), first)
  assert.equal(initialStop([]), undefined)
})

function box(left, top, width, height) {
  return { left, top, right: left + width, bottom: top + height }
}

test('三列看板从主指数移入同列资金图或相邻指数卡', () => {
  const main = box(300, 40, 600, 400)
  const funding = box(300, 490, 600, 230)
  const tile = box(0, 180, 275, 120)
  const breadth = box(925, 80, 275, 130)
  const stops = [main, funding, tile, breadth, box(0, 50, 275, 120)]
  assert.equal(nearest(main, stops, 'ArrowLeft'), tile)
  assert.equal(nearest(main, stops, 'ArrowRight'), breadth)
  assert.equal(nearest(main, stops, 'ArrowDown'), funding)
  assert.equal(nearest(main, stops, 'ArrowUp'), undefined)
})

test('五列电视布局缩放后仍按所在行选择邻居', () => {
  for (const zoom of [0.6, 1, 1.25]) {
    const [index, main, breadth, funding, rankings, turnover, anomalies] = [
      [0, 45, 250, 100],
      [260, 40, 600, 410],
      [880, 80, 350, 140],
      [880, 270, 350, 180],
      [1250, 0, 320, 300],
      [1250, 340, 320, 110],
      [1590, 40, 320, 410],
    ].map(values => box(...values.map(value => value * zoom)))
    const stops = [index, main, breadth, funding, rankings, turnover, anomalies]
    assert.equal(nearest(breadth, stops, 'ArrowRight'), rankings)
    assert.equal(nearest(funding, stops, 'ArrowRight'), turnover)
    assert.equal(nearest(turnover, stops, 'ArrowRight'), anomalies)
    assert.equal(nearest(rankings, stops, 'ArrowDown'), turnover)
    assert.equal(nearest(anomalies, stops, 'ArrowRight'), undefined)
  }
})

test('涨跌家数按图表、摘要、右上角涨跌停依次上下移动', () => {
  const limits = box(190, 10, 126, 21)
  const summary = box(10, 36, 306, 32)
  const chart = box(10, 74, 306, 150)
  const stops = [chart, limits, summary, box(335, 10, 310, 300)]
  assert.equal(nearest(chart, stops, 'ArrowUp'), summary)
  assert.equal(nearest(summary, stops, 'ArrowUp'), limits)
  assert.equal(nearest(limits, stops, 'ArrowDown'), summary)
  assert.equal(nearest(summary, stops, 'ArrowDown'), chart)
})

test('跳过没有面积的元素，边界不绕回，异动首行可上移到工具栏', () => {
  const first = box(0, 40, 300, 28)
  const pause = box(230, 8, 24, 24)
  const stops = [box(0, 36, 300, 0), box(150, 10, 0, 28), pause, box(262, 8, 24, 24)]
  assert.equal(nearest(first, stops, 'ArrowUp'), pause)
  assert.equal(nearest(first, stops, 'ArrowDown'), undefined)
  assert.equal(nearest(first, stops, 'ArrowLeft'), undefined)
})

test('明细从指定分钟或档位开始，左右不越界，Home 和 End 到首尾', () => {
  assert.equal(inspectionIndex('Enter', 9, 4), 4)
  assert.equal(inspectionIndex('Enter', 0, 0), undefined)
  assert.equal(inspectionIndex('ArrowLeft', 9, 0), 0)
  assert.equal(inspectionIndex('ArrowRight', 9, 8), 8)
  assert.equal(inspectionIndex('ArrowLeft', 9, 4), 3)
  assert.equal(inspectionIndex('ArrowRight', 9, 4), 5)
  assert.equal(inspectionIndex('Home', 9, 5), 0)
  assert.equal(inspectionIndex('End', 9, 5), 8)
  assert.equal(inspectionIndex('ArrowUp', 9, 4), undefined)
})

test('保留输入法、组合键和控件处理过的事件，允许 Shift 输入问号', () => {
  for (const flag of ['isComposing', 'defaultPrevented', 'ctrlKey', 'altKey', 'metaKey']) {
    assert.ok(ignoreKey({ [flag]: true }))
  }
  assert.ok(!ignoreKey({ shiftKey: true, key: '?' }))
})
