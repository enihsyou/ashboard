import assert from 'node:assert/strict'
import test from 'node:test'
import { cancelDialog, closeDialog } from '../src/ui/dialog-close.ts'

test('a guide releases modal focus before updating React state', () => {
  const steps = []
  const dialog = { close: () => steps.push('native') }
  closeDialog(dialog, () => steps.push('react'))
  assert.deepEqual(steps, ['native', 'react'])
})

test('cancel from a file input or nested dialog does not reach the parent handler', () => {
  cancelDialog({ target: {}, currentTarget: {} }, assert.fail, assert.fail)
})

test('Escape can dismiss a tip first, then close the dialog on the next press', () => {
  let tipVisible = true
  let closed = 0
  const dialog = new EventTarget()
  function dismissTip(event) {
    if (!tipVisible) return
    event.preventDefault()
    tipVisible = false
  }
  dialog.addEventListener('cancel', event =>
    cancelDialog(
      event,
      () => {
        closed++
      },
      dismissTip,
    ),
  )
  const escape = () => dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
  assert.equal(escape(), false)
  assert.equal(closed, 0)
  assert.equal(escape(), true)
  assert.equal(closed, 1)
})
