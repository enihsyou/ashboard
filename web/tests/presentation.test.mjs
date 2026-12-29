import assert from 'node:assert/strict'
import test from 'node:test'
import { feedLabel } from '../src/market/data-status.ts'
import { formatAmount, formatDelta, formatInteger, formatPercent, formatPrice } from '../src/presentation.ts'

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
  assert.equal(formatAmount(1_000_000_000_000, true), '+1.00万亿')
})

test('默认行情口径省略，单市场和海外数据源按接口原样展示', () => {
  assert.equal(feedLabel(), '')
  assert.equal(feedLabel({ scope: null }), '')
  assert.equal(feedLabel({ scope: '沪深' }), '')
  for (const scope of ['沪', '深', '东方财富', 'NAVER 证券']) assert.equal(feedLabel({ scope }), scope)
})
