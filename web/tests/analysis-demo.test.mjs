import test from 'node:test'
import assert from 'node:assert/strict'
import { days, profileHistory, latest, prior, sampleReport, snapshot } from '../src/analysis-demo/sample.ts'

test('示例中的日成交量和分价合计一致，最近五日占比对应报告所引用的价位', () => {
  for (const day of days) {
    assert.equal(
      Object.values(day.prices).reduce((a, b) => a + b),
      day.vol,
      day.date,
    )
  }
  const window = snapshot(latest.date)
  const { rows, total, peak } = profileHistory(window)
  assert.equal(((100 * profileHistory(window.slice(-5)).total) / total).toFixed(1), '18.6')
  assert.equal(peak.low, 420)
  assert.equal(peak.total, 2541550)
  assert.equal(
    rows.reduce((a, r) => a + r.total, 0),
    31591722,
  )
  for (const [price, lots, pct] of [
    [418, 1841407, '19.0'],
    [421, 1975824, '74.8'],
  ]) {
    const row = rows.find(r => r.low === price)
    assert.equal(row.total, lots)
    assert.equal(row.volumes.filter(Boolean).length, 8)
    assert.equal(((row.recent / row.total) * 100).toFixed(1), pct)
  }
})

test('历史报告的两张图都截止在分析当天，所有标注都能定位到成交价', () => {
  for (const report of [prior, latest, sampleReport('演示服务', 1), sampleReport('演示服务', 10)]) {
    const window = snapshot(report.date)
    assert.equal(window.length, 20)
    assert.equal(window.at(-1).date, report.date)
    const { rows } = profileHistory(window)
    for (const level of report.levels) {
      assert.ok(rows.some(row => row.low >= level.low && row.low <= level.high && row.total > 0))
    }
  }
})
