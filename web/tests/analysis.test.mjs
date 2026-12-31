import test from 'node:test'
import assert from 'node:assert/strict'
import { analysisCandles, filterReports, initialTask, pending, change, watchAnalyses } from '../src/analysis/tasks.ts'
import { dashboardDialog } from '../src/dashboard-dialog.ts'

test('分析预览在收盘前后都保留最近 20 根已收盘日 K', () => {
  const rows = Array.from({ length: 21 }, (_, i) => ({ date: '2026-12-' + String(i + 1).padStart(2, '0') }))
  const close = Date.parse('2026-12-21T15:00:00+08:00')
  assert.deepEqual(analysisCandles(rows, close - 1), rows.slice(0, 20))
  assert.deepEqual(analysisCandles(rows, close), rows.slice(1))
  assert.deepEqual(analysisCandles(rows.slice(0, 20), close - 1), rows.slice(0, 20))
})

test('重开分析优先显示未完成任务，结束后回到最近一条记录', () => {
  const report = { state: 'completed' }
  for (const state of ['preparing', 'sending', 'waiting', 'claimed']) {
    const active = { state }
    assert.equal(initialTask([report, active]), active)
  }
  for (const state of ['failed', 'cancelled', 'completed', 'expired']) {
    assert.equal(pending({ state }), false)
    assert.equal(initialTask([report, { state }]), report)
  }
  assert.equal(initialTask([]), undefined)
})

test('个股分析只向同源接口提交股票、分析师、截止日和期限', async t => {
  const choice = { symbol: 'sh600050', analyst_id: 'one', as_of: '2026-12-25', horizon: 5 }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/analysis/tasks')
    assert.equal(options.headers['X-Ashboard'], 'analysis')
    assert.equal(options.headers.Authorization, undefined)
    assert.deepEqual(JSON.parse(options.body), choice)
    return Response.json({ id: 'task' }, { status: 202 })
  })
  assert.deepEqual(await change('/tasks', 'POST', choice), { id: 'task' })
})

test('从帮助打开 AI 分析服务，接收设备配置不打断设置，关闭后返回看板', () => {
  const settings = dashboardDialog({ kind: 'help' }, { kind: 'analysts' })
  assert.equal(settings.kind, 'analysts')
  assert.equal(dashboardDialog(settings, { kind: 'close', target: 'config' }), settings)
  assert.equal(dashboardDialog(settings, { kind: 'close', target: 'analysts' }), undefined)
})

test('自选只在前台订阅分析中的股票，断线清除光圈，重连按整份列表恢复', t => {
  const original = { document: globalThis.document, EventSource: globalThis.EventSource }
  t.after(() => Object.assign(globalThis, original))
  const streams = []
  const document = new EventTarget()
  globalThis.document = document
  globalThis.EventSource = class extends EventTarget {
    constructor(url) {
      super()
      assert.equal(url, '/api/analysis/active/events')
      streams.push(this)
    }
    close() {
      this.closed = true
    }
  }
  let active
  const close = watchAnalyses(symbols => (active = symbols))
  streams[0].onmessage({ data: '["sh600050"]' })
  assert.deepEqual(active, new Set(['sh600050']))
  streams[0].onerror()
  assert.equal(active, undefined)
  streams[0].onmessage({ data: '["sz000001"]' })
  assert.deepEqual(active, new Set(['sz000001']))
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(streams[0].closed, true)
  assert.equal(active, undefined)
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  streams[1].onmessage({ data: '[]' })
  assert.deepEqual(active, new Set())
  close()
  assert.equal(streams[1].closed, true)
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(streams.length, 2)
})

test('研判报告可按股票、分析师和结论查找，保留同股多次研判的顺序，名录缺失时仍可用代码搜索', () => {
  const names = new Map([['sh600050', '中国联通']])
  const recent = { request: { symbol: 'sh600050' }, analyst: '量价研判 · Workflow', title: '震荡回踩' }
  const other = { request: { symbol: 'sz000001' }, analyst: '短线', title: '回落缩量' }
  const old = { ...recent, title: '放量突破' }
  const entries = [recent, other, old]
  assert.deepEqual(filterReports(entries, names, ' 联通 '), [recent, old])
  assert.deepEqual(filterReports(entries, names, 'workflow'), [recent, old])
  assert.deepEqual(filterReports(entries, names, '000001'), [other])
  assert.deepEqual(filterReports(entries, names, '突破'), [old])
  assert.deepEqual(filterReports(entries, names, '  '), entries)
  assert.deepEqual(filterReports(entries, names, '未找到'), [])
})

test('重命名只向选中分析师提交新名称和管理凭据', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/analysis/analysts/one')
    assert.equal(options.method, 'PATCH')
    assert.equal(options.headers.Authorization, 'Bearer admin')
    assert.deepEqual(JSON.parse(options.body), { name: '量价研判' })
    return Response.json(null)
  })
  await change('/analysts/one', 'PATCH', { name: '量价研判' }, 'admin')
})
