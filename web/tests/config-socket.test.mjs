import assert from 'node:assert/strict'
import test from 'node:test'
import { configEvents } from '../src/config/config-socket.ts'

test.beforeEach(t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const original = globalThis.WebSocket
  const sockets = []
  globalThis.location = { protocol: 'https:', host: 'screen.test:8443' }
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url
      sockets.push(this)
    }
    send(value) {
      this.request = JSON.parse(value)
    }
    deliver(message) {
      this.onmessage({ data: JSON.stringify(message) })
    }
    close() {
      this.closed = true
      this.onclose?.({ code: 1000 })
    }
  }
  t.sockets = sockets
  t.after(() => {
    globalThis.WebSocket = original
    delete globalThis.location
  })
})

test('trusted screens re-register on a secure connection and cancel pending retries on cleanup', t => {
  const request = { mode: 'trusted', name: '客厅电视', secret: 'a'.repeat(64) }
  const messages = []
  const stop = configEvents(request, message => messages.push(message))
  const [socket] = t.sockets
  assert.equal(socket.url, 'wss://screen.test:8443/api/config/ws')
  socket.onopen()
  assert.deepEqual(socket.request, request)
  socket.deliver({ event: 'registered', data: 'key' })
  socket.onclose({ code: 1006 })
  assert.deepEqual(messages, [{ event: 'registered', data: 'key' }, { event: 'disconnected' }])
  t.mock.timers.runAll()
  const next = t.sockets[1]
  next.onopen()
  assert.deepEqual(next.request, request)
  next.onclose({ code: 1006 })
  stop()
  t.mock.timers.runAll()
  assert.equal(t.sockets.length, 2)
})

test('temporary receivers replace stale codes after disconnect and stop after delivery or expiry', t => {
  globalThis.location.protocol = 'http:'
  for (const end of [{ event: 'config', data: '{"theme":"light"}' }, { event: 'expired' }]) {
    const messages = []
    const stop = configEvents({ mode: 'temporary' }, message => messages.push(message))
    const first = t.sockets.at(-1)
    assert.equal(first.url, 'ws://screen.test:8443/api/config/ws')
    first.onopen()
    assert.deepEqual(first.request, { mode: 'temporary' })
    first.deliver({ event: 'code', data: '000123' })
    first.onclose({ code: 1006 })
    t.mock.timers.runAll()
    const next = t.sockets.at(-1)
    assert.notEqual(first, next)
    next.deliver({ event: 'code', data: '000456' })
    next.deliver(end)
    assert.deepEqual(
      messages.map(message => message.event),
      ['code', 'disconnected', 'code', end.event],
    )
    assert.deepEqual(messages.at(-1), end)
    assert.equal(next.closed, true)
    t.mock.timers.runAll()
    assert.equal(t.sockets.at(-1), next)
    stop()
  }
})

test('policy rejection does not reconnect with the same invalid payload', t => {
  const messages = []
  const stop = configEvents({ mode: 'temporary' }, message => messages.push(message))
  t.sockets[0].onclose({ code: 1008 })
  t.mock.timers.runAll()
  assert.equal(t.sockets.length, 1)
  assert.deepEqual(messages, [{ event: 'rejected' }])
  stop()
})
