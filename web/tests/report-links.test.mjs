import test from 'node:test'
import assert from 'node:assert/strict'
import { latest, prior, snapshot } from '../src/analysis-demo/sample.ts'
import { reportLinks } from '../src/analysis/report-links.ts'

const days = snapshot(latest.date)
function links(text, window = days) {
  const matches = reportLinks(text, window)
  for (const link of matches) assert.equal(text.slice(link.start, link.start + link.text.length), link.text)
  return matches.map(({ text, mark }) => [text, mark])
}

test('正文按分识别单价和共用单位的价带，保留原文和出现顺序', () => {
  const text = '先看4.26至4.27元能否守住。若收上4.31元，关注4.29～4.31 元近5日成交168.52万手，占26.7%。'
  assert.deepEqual(links(text), [
    ['4.26至4.27元', { kind: 'price', low: 426, high: 427 }],
    ['4.31元', { kind: 'price', low: 431, high: 431 }],
    ['4.29～4.31 元', { kind: 'price', low: 429, high: 431 }],
  ])
  assert.deepEqual(links('4.31 元 – 4.3 元，4.31元'), [
    ['4.31 元 – 4.3 元', { kind: 'price', low: 430, high: 431 }],
    ['4.31元', { kind: 'price', low: 431, high: 431 }],
  ])
})

test('金额、涨跌、手数、比例、日期片段、越界和精度不符的报价都不画线', () => {
  for (const text of [
    '成交额4.31亿元，净流出4.26万元，成交金额约 4.29 元，手续费4.31元，每笔4.29元，4.26元/手',
    '上涨 4.26 元，4.31%，4.29万手，近5日，4.29，12.25，2026-12-31',
    '4.266元，1,004.26元，-4.29元，0元，40至4.27元，4.26～5.01元',
  ])
    assert.deepEqual(links(text), [])
  assert.deepEqual(links(latest.summary, []), [])
})

test('日期只定位当前报告的交易日，不把别的年份、周末或未来日期套到快照上', () => {
  const old = snapshot(prior.date)
  const date = { kind: 'day', date: '2026-12-11' }
  assert.deepEqual(links(prior.summary, old), [['12 月 11 日', date]])
  assert.deepEqual(links('2026年12月11日和2026-12-11', old), [
    ['2026年12月11日', date],
    ['2026-12-11', date],
  ])
  assert.deepEqual(links('2025年12月11日，2025-12-11，12月12日，12月25日，11 日', old), [])
  assert.deepEqual(links('12月25日'), [['12月25日', { kind: 'day', date: latest.date }]])
})

test('全日成交量要同时核对日期和手数，忽略多日合计和相近数值', () => {
  const today = { kind: 'day', date: latest.date }
  assert.deepEqual(links(latest.summary), [
    ['4.16 元', { kind: 'price', low: 416, high: 416 }],
    ['4.23 元', { kind: 'price', low: 423, high: 423 }],
    ['91.47 万手', today],
    ['4.26 元', { kind: 'price', low: 426, high: 426 }],
  ])
  assert.deepEqual(links('12月25日成交量为914672手'), [
    ['12月25日', today],
    ['914672手', today],
  ])
  assert.deepEqual(links('今天成交91.48万手，近5日成交91.47万手，今日该档成交91.47万手'), [])
  assert.deepEqual(links('今天成交91.47万手', snapshot(prior.date)), [])
})
