import assert from 'node:assert/strict'
import test from 'node:test'
import { formatDelta, formatInteger, formatPercent, formatPrice } from '../src/presentation.ts'

test('market figures keep continuous digits even above four places', () => {
  assert.equal(formatInteger(1234567), '1234567')
  assert.equal(formatPrice(12345.6), '12345.60')
  assert.equal(formatDelta(1234.5), '+1234.50')
  assert.equal(formatDelta(-1234.5), '-1234.50')
  assert.equal(formatPercent(1234.5), '1234.50%')
})
