import assert from 'node:assert/strict'
import test from 'node:test'
import { alertSettings, dashboardDialog } from '../src/dashboard-dialog.ts'

test('following a guide replaces help and closing the destination returns to the board', () => {
  const help = dashboardDialog(undefined, { kind: 'help' })
  const alerts = dashboardDialog(help, alertSettings())
  assert.deepEqual(alerts, { kind: 'alerts', symbol: 'funding' })
  assert.equal(dashboardDialog(alerts, { kind: 'close', target: 'alerts' }), undefined)
})

test('receiving configuration only closes the configuration dialog', () => {
  const received = { kind: 'close', target: 'config' }
  const alerts = alertSettings('sh510300')
  assert.equal(dashboardDialog({ kind: 'config' }, received), undefined)
  assert.deepEqual(dashboardDialog(alerts, received), { kind: 'alerts', symbol: 'sh510300' })
  assert.equal(dashboardDialog(undefined, received), undefined)
})
