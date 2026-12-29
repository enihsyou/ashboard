import assert from 'node:assert/strict'
import test from 'node:test'
import { watchEtfActivity } from '../src/etf/etf-minutes.ts'

test('ETF stream resets on loss and closes on final snapshot or unsubscribe', t => {
  let stream
  globalThis.EventSource = class extends EventTarget {
    constructor(url) {
      super()
      assert.equal(url, '/api/etf-activity/events?trade_date=2026-12-14')
      stream = this
    }
    close() {
      this.closed = true
    }
  }
  t.after(() => {
    delete globalThis.EventSource
  })
  const seen = []
  const listen = () => watchEtfActivity('2026-12-14', rows => seen.push(rows))
  listen()
  stream.onmessage({ data: '{"rows":[{"latest":0}],"surges":[]}' })
  stream.onerror()
  stream.dispatchEvent(new MessageEvent('unavailable', { data: '{"final":false}' }))
  stream.dispatchEvent(new MessageEvent('final', { data: '{"rows":[{"latest":239}],"surges":[]}' }))
  assert.deepEqual(seen, [{ rows: [{ latest: 0 }], surges: [] }, undefined, undefined, { rows: [{ latest: 239 }], surges: [] }])
  assert.ok(stream.closed)
  const stop = listen()
  stop()
  assert.ok(stream.closed)
})
