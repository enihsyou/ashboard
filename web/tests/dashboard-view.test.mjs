import assert from 'node:assert/strict'
import test from 'node:test'
import { dashboardCapabilities } from '../src/dashboard-view.ts'

test('切换主屏模式和节能只缩减展示订阅，不切断后台实盘报警或画中画', () => {
  for (const mode of ['live', 'paused', 'review', 'replay', 'simulation']) {
    for (const suspended of [true, false]) {
      const capabilities = dashboardCapabilities(mode, mode === 'review', suspended, 'connected', 'open')
      assert.equal(capabilities.backgroundAlerts, true)
      assert.equal(capabilities.pipLive, true)
      assert.equal(capabilities.liveCharts, mode === 'live' && !suspended)
      assert.equal(capabilities.liveQuotes, mode === 'live')
      assert.equal(capabilities.animateNumbers, !suspended && ['live', 'simulation'].includes(mode))
      assert.equal(capabilities.canPause, ['live', 'paused'].includes(mode))
      assert.equal(capabilities.interactiveCharts, capabilities.canPause && !suspended)
    }
  }
})

test('当日回放与历史回放都用快照，只有后者沿用历史空态', () => {
  for (const historical of [true, false]) {
    const capabilities = dashboardCapabilities('replay', historical, false, 'reconnecting', 'closed')
    assert.equal(capabilities.historicalEmptyState, historical)
    assert.equal(capabilities.snapshotQuotes, true)
    assert.equal(capabilities.streamFailed, false)
    assert.equal(capabilities.backgroundAlerts, false)
    assert.equal(capabilities.pipLive, false)
  }
})
