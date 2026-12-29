import assert from 'node:assert/strict'
import test from 'node:test'
import { feedLabel } from '../src/market/data-status.ts'
import {
  formatAmount,
  formatChartAmount,
  formatNetFlow,
  formatNoticeAmount,
  formatTurnoverDifference,
  formatYuan,
} from '../src/market/amount.ts'
import { formatDelta, formatInteger, formatPercent, formatPrice } from '../src/presentation.ts'

test('market figures keep continuous digits even above four places', () => {
  assert.equal(formatInteger(1234567), '1234567')
  assert.equal(formatPrice(12345.6), '12345.60')
  assert.equal(formatDelta(1234.5), '+1234.50')
  assert.equal(formatDelta(-1234.5), '-1234.50')
  assert.equal(formatPercent(1234.5), '1234.50%')
})

test('缺报价不显示为零，持平不加正号，缺值不带单位', () => {
  for (const missing of [undefined, null]) {
    assert.equal(formatPrice(missing), '—')
    assert.equal(formatDelta(missing, '%'), '—')
    assert.equal(formatPercent(missing), '—')
    assert.equal(formatAmount(missing), '—')
  }
  assert.equal(formatPrice(0), '0.00')
  assert.equal(formatDelta(-0, '%'), '0.00%')
  assert.equal(formatDelta(0.01, '%'), '+0.01%')
})

test('金额在万、亿、万亿切换单位，净流出按绝对值选单位并保留负号', () => {
  assert.equal(formatAmount(9999), '9999.00')
  assert.equal(formatAmount(10_000), '1.00万')
  assert.equal(formatAmount(-100_000_000), '-1.00亿')
  assert.equal(formatAmount(1_000_000_000_000, 'signed'), '+1.00万亿')
})

test('累计成交额标题只对亿取整，万亿保留两位，明细仍用原值', () => {
  assert.equal(formatAmount(null, 'compact'), '—')
  assert.equal(formatAmount(0, 'compact'), '0.00')
  assert.equal(formatAmount(1.25e4, 'compact'), '1.25万')
  assert.equal(formatAmount(1e8, 'compact'), '1亿')
  assert.equal(formatAmount(9204.37e8, 'compact'), '9204亿')
  assert.equal(formatAmount(9876.54e8, 'compact'), '9877亿')
  assert.equal(formatAmount(1e12, 'compact'), '1.00万亿')
  assert.equal(formatAmount(1.523e12, 'compact'), '1.52万亿')
  assert.equal(formatChartAmount(9204.37e8), '9204.37 亿')
  assert.equal(formatAmount(9204.37e8), '9204.37亿')
})

test('默认行情口径省略，单市场和海外数据源按接口原样展示', () => {
  assert.equal(feedLabel(), '')
  assert.equal(feedLabel({ scope: null }), '')
  assert.equal(feedLabel({ scope: '沪深' }), '')
  for (const scope of ['沪', '深', '东方财富', 'NAVER 证券']) assert.equal(feedLabel({ scope }), scope)
})

test('图表固定用亿，提醒保留两位，净流入与指数提示保留所需的元字', () => {
  assert.equal(formatChartAmount(1.25e12), '12500 亿')
  assert.equal(formatChartAmount(123450000, true), '+1.23 亿')
  assert.equal(formatChartAmount(0, true), '0 亿')
  assert.equal(formatChartAmount(null, true), '—')
  assert.equal(formatNoticeAmount(-1.2e8), '-1.20 亿')
  assert.equal(formatNoticeAmount(1.2e8, 'full'), '1.20亿元')
  assert.equal(formatYuan(1e8), '1.00亿元')
  assert.equal(formatNetFlow(null), '—')
  assert.equal(formatNetFlow(-9999), '-9999.00元')
  assert.equal(formatNetFlow(10000), '+1.00万')
})

test('成交额较上日差额达到一亿后取整，持平单独提示', () => {
  assert.equal(formatTurnoverDifference(0), '较上日持平')
  assert.equal(formatTurnoverDifference(-1.5e4), '较上日 -1.50万')
  assert.equal(formatTurnoverDifference(1e8), '较上日 +1亿')
  assert.equal(formatTurnoverDifference(-1.52e8), '较上日 -2亿')
})
