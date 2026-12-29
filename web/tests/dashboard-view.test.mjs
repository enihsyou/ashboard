import assert from 'node:assert/strict'
import test from 'node:test'
import { dashboardCapabilities } from '../src/dashboard-view.ts'

test('开市时切换主屏和节能都保留实盘报警与画中画，只有前台实时主屏刷新图表', () => {
  for (const [mode, quotes, charts, interactive, animation, canPause] of [
    ['live', true, true, true, true, true],
    ['paused', false, false, true, false, true],
    ['review', false, false, false, false, false],
    ['replay', false, false, false, false, false],
    ['simulation', false, false, false, true, false],
  ]) {
    const screen = suspended => dashboardCapabilities(mode, mode === 'review', suspended, 'connected', 'open')
    const foreground = screen(false)
    assert.deepEqual(
      [foreground.liveCharts, foreground.interactiveCharts, foreground.animateNumbers],
      [charts, interactive, animation],
      mode,
    )
    const background = screen(true)
    assert.deepEqual([background.liveCharts, background.interactiveCharts, background.animateNumbers], [false, false, false], mode)
    for (const view of [foreground, background]) {
      assert.equal(view.backgroundAlerts, true, mode)
      assert.equal(view.pipLive, true, mode)
      assert.equal(view.liveQuotes, quotes, mode)
      assert.equal(view.showQuoteDelay, quotes, mode)
      assert.equal(view.canPause, canPause, mode)
    }
  }
})

test('开市重连暂停报警并提示断流，午休保持连接但画中画停采', () => {
  const reconnect = dashboardCapabilities('live', false, false, 'reconnecting', 'open')
  assert.equal(reconnect.backgroundAlerts, false)
  assert.equal(reconnect.streamFailed, true)
  assert.equal(reconnect.showQuoteDelay, false)
  assert.equal(dashboardCapabilities('live', false, false, 'connecting').showQuoteDelay, false)
  assert.equal(reconnect.pipLive, true)
  const lunch = dashboardCapabilities('live', false, false, 'connected', 'break')
  assert.equal(lunch.backgroundAlerts, true)
  assert.equal(lunch.streamFailed, false)
  assert.equal(lunch.showQuoteDelay, true) // A 股午休时，港股可能仍在交易。
  assert.equal(lunch.pipLive, false)
})

test('休市仍能预览单项和多项延迟，实盘订阅和报警保持原状', () => {
  for (const phase of ['open', 'closed']) {
    const original = dashboardCapabilities('live', false, false, 'connected', phase)
    assert.equal(original.delayPreview, 'off')
    for (const preview of ['single', 'multiple']) {
      const view = dashboardCapabilities('live', false, false, 'connected', phase, preview)
      assert.deepEqual(view, { ...original, delayPreview: preview })
    }
  }
})

test('暂停、复盘、回放、分时模拟和失去连接时退出延迟预览', () => {
  for (const mode of ['paused', 'review', 'replay', 'simulation']) {
    assert.equal(dashboardCapabilities(mode, mode === 'review', false, 'connected', 'open', 'multiple').delayPreview, 'off')
  }
  for (const connection of ['connecting', 'reconnecting']) {
    assert.equal(dashboardCapabilities('live', false, false, connection, 'open', 'single').delayPreview, 'off')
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
