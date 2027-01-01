import assert from 'node:assert/strict'
import test from 'node:test'
import { dashboardCapabilities } from '../src/dashboard-view.ts'

test('开市时切换主屏和节能都保留实盘报警与画中画，只有前台实时主屏刷新图表', () => {
  for (const [mode, quotes, charts, interactive, animation] of [
    ['live', true, true, true, true],
    ['fast', true, true, true, false],
    ['paused', false, false, true, false],
  ]) {
    const screen = suspended => dashboardCapabilities(mode, suspended, 'connected', 'open')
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
    }
  }
})

test('手动快进冻结卡片和展示订阅，保留报警并在到达后恢复刷新', () => {
  const seek = dashboardCapabilities('seeking', false, 'connected', 'open')
  assert.ok(seek.freezeCards)
  assert.ok(seek.backgroundAlerts)
  assert.ok(!seek.paused && !seek.liveQuotes && !seek.liveCharts && !seek.showQuoteDelay)
  const live = dashboardCapabilities('live', false, 'connected', 'open')
  assert.ok(!live.freezeCards && live.liveQuotes && live.liveCharts && live.animateNumbers)
})

test('开市重连暂停报警并提示断流，午休保持连接但画中画停采', () => {
  const reconnect = dashboardCapabilities('live', false, 'reconnecting', 'open')
  assert.equal(reconnect.backgroundAlerts, false)
  assert.equal(reconnect.streamFailed, true)
  assert.equal(reconnect.showQuoteDelay, false)
  assert.equal(dashboardCapabilities('live', false, 'connecting').showQuoteDelay, false)
  assert.equal(reconnect.pipLive, true)
  const lunch = dashboardCapabilities('live', false, 'connected', 'break')
  assert.equal(lunch.backgroundAlerts, true)
  assert.equal(lunch.streamFailed, false)
  assert.equal(lunch.showQuoteDelay, true) // A 股午休时，港股可能仍在交易。
  assert.equal(lunch.pipLive, false)
})

test('休市仍能预览单项和多项延迟，实盘订阅和报警保持原状', () => {
  for (const phase of ['open', 'closed']) {
    const original = dashboardCapabilities('live', false, 'connected', phase)
    assert.equal(original.delayPreview, 'off')
    for (const preview of ['single', 'multiple']) {
      const view = dashboardCapabilities('live', false, 'connected', phase, preview)
      assert.deepEqual(view, { ...original, delayPreview: preview })
    }
  }
})

test('暂停和失去连接时退出延迟预览', () => {
  assert.equal(dashboardCapabilities('paused', false, 'connected', 'open', 'multiple').delayPreview, 'off')
  for (const connection of ['connecting', 'reconnecting']) {
    assert.equal(dashboardCapabilities('live', false, connection, 'open', 'single').delayPreview, 'off')
  }
})
