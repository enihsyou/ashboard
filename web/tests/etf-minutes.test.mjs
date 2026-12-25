import assert from 'node:assert/strict'
import test from 'node:test'
import { watchEtfActivity } from '../src/etf-minutes.ts'

test('ETF stream resets on loss and closes on final snapshot or unsubscribe', t => {
  let stream
  globalThis.EventSource = class extends EventTarget {
    constructor(url) {
      super()
      assert.equal(url, '/api/etf-activity/events?trade_date=2026-12-14')
      stream = this
    }
    close() { this.closed = true }
  }
  t.after(() => { delete globalThis.EventSource })
  const seen = []
  const listen = () => watchEtfActivity('2026-12-14', rows => seen.push(rows))
  listen()
  stream.onmessage({ data: '[{"latest":0}]' })
  stream.onerror()
  stream.dispatchEvent(new MessageEvent('unavailable', { data: '{"final":false}' }))
  stream.dispatchEvent(new MessageEvent('final', { data: '[{"latest":239}]' }))
  assert.deepEqual(seen, [[{ latest: 0 }], undefined, undefined, [{ latest: 239 }]])
  assert.ok(stream.closed)
  const stop = listen()
  stop()
  assert.ok(stream.closed)
})
