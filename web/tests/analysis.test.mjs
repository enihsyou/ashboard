import test from 'node:test'
import assert from 'node:assert/strict'
import { initialTask, pending, change } from '../src/analysis/tasks.ts'
import { dashboardDialog } from '../src/dashboard-dialog.ts'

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

test('分析服务设置不受设备配置接收影响，关闭后返回看板', () => {
  const settings = dashboardDialog(undefined, { kind: 'analysts' })
  assert.equal(dashboardDialog(settings, { kind: 'close', target: 'config' }), settings)
  assert.equal(dashboardDialog(settings, { kind: 'close', target: 'analysts' }), undefined)
})
