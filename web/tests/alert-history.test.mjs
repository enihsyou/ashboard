import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { anomalyNotice, noticeText } from '../src/alerts/alert-notice.ts'
import { addToWatchlist } from '../src/securities/security-catalog.ts'
import { etfNotice } from '../src/etf/etf.ts'
import { serializeConfig, parseConfig } from '../src/config/config-transfer.ts'
import { speechStatusView } from '../src/alerts/speech-status.ts'
import { setSpeechStatus, readAlertHistory, recordAlerts } from '../src/alerts/alert-history.ts'

const at = Date.parse('2026-12-14T10:00:00+08:00')
const stock = { id: 1, ...anomalyNotice({ name: '平安银行', symbol: 'sz000001', label: '快速拉升', direction: 'up' }) }
const index = { id: 2, name: '上证指数', event: '今日上涨1.10%', direction: 'up', speech: '上证指数涨幅达标！' }

test.beforeEach(t => {
  const storage = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return storage.size
      },
      key: index => [...storage.keys()][index] ?? null,
      getItem: key => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
  })
  t.after(() => {
    delete globalThis.localStorage
  })
})

test('restores the latest visible toast text first with only stocks linked', () => {
  assert.deepEqual(readAlertHistory(), [])
  recordAlerts([], [stock, index], at)
  const rows = readAlertHistory()
  assert.deepEqual(rows.map(noticeText), ['上证指数，今日上涨1.10%', '平安银行，快速拉升'])
  assert.deepEqual(
    rows.map(row => row.stockSymbol),
    [undefined, 'sz000001'],
  )
  assert.equal(rows[1].at, at)
  assert.equal('speech' in rows[1], false)
  assert.equal(anomalyNotice({ symbol: 'test', name: '自定义', label: '快涨' }).security, undefined)
})

test('a saved ETF remains eligible for the watchlist when reopened from alert history', () => {
  const security = { symbol: 'sh510300', name: '沪深300ETF', kind: 'etf' }
  const fund = { ...etfNotice(security, { minutes: 3, amount: 1e9, ratio: 5 }), id: 2 }
  recordAlerts([], [stock, fund], at, 'started')
  const watchlist = readAlertHistory().reduce(
    (list, { stockSymbol: symbol, kind, name }) => addToWatchlist(list, { symbol, kind, name }),
    [],
  )
  assert.deepEqual(watchlist, [security, stock.security])
  assert.deepEqual(parseConfig(serializeConfig({ watchlist })), { watchlist })
})

test('simulation tags stay out of the toast body but identify tests in history', () => {
  const simulated = { ...stock, tag: '测试' }
  assert.equal(noticeText(simulated), '平安银行，快速拉升')
  recordAlerts([], [simulated], at)
  assert.equal(noticeText(readAlertHistory()[0]), '平安银行，测试，快速拉升')
})

test('marks only the spoken event even after more alerts arrive and history reloads', () => {
  const batch = recordAlerts([], [stock, { ...stock, id: 2 }], at)
  const rows = recordAlerts(batch, [stock], at + 1)
  const updated = setSpeechStatus(rows, at, stock.id, 'started')
  assert.deepEqual(
    updated.map(row => row.status),
    [undefined, undefined, 'started'],
  )
  assert.deepEqual(readAlertHistory(), updated)
  assert.equal(rows[2].status, undefined)
})

test('retains more than 100 entries and keeps older Beijing dates in separate buckets', () => {
  let rows = []
  for (let i = 0; i < 102; i++) rows = recordAlerts(rows, [stock], at + i)
  const nextDay = Date.parse('2026-12-15T00:00:00+08:00')
  recordAlerts(rows, [index], nextDay)
  const restored = readAlertHistory()
  assert.equal(restored.length, 103)
  assert.equal(restored[0].at, nextDay)
  assert.equal(restored.at(-1).at, at)
  assert.equal(JSON.parse(localStorage.getItem('ashboard:alert-history:2026-12-15')).data.length, 1)
  assert.equal(setSpeechStatus(restored, at, stock.id, 'started').at(-1).status, 'started')
})

test('a broken day or unknown speech status does not hide other dates', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const rows = recordAlerts([], [stock], at)
  localStorage.setItem('ashboard:alert-history:2026-12-13', '{')
  localStorage.setItem('ashboard:alert-history:2026-12-12', JSON.stringify({ version: 1, data: [{ ...rows[0], status: 'unknown' }] }))
  assert.deepEqual(readAlertHistory(), rows)
  assert.equal(warn.mock.callCount(), 2)
  assert.equal(localStorage.getItem('ashboard:alert-history:2026-12-13'), '{')
  assert.ok(localStorage.getItem('ashboard:alert-history:2026-12-12'))
})

test('blocked storage leaves the in-memory history available', t => {
  t.mock.method(console, 'warn', () => {})
  localStorage.setItem = () => {
    throw new Error('quota')
  }
  const rows = recordAlerts([], [stock], at)
  assert.equal(rows[0].stockSymbol, 'sz000001')
  assert.equal(setSpeechStatus(rows, at, stock.id, 'started')[0].status, 'started')
})

test('muted and blocked notices keep distinct reasons after reload', () => {
  const muted = recordAlerts([], [stock], at, 'stopped')
  const rows = recordAlerts(muted, [index], at + 1)
  setSpeechStatus(rows, at + 1, index.id, 'blocked')
  assert.deepEqual(
    readAlertHistory().map(row => row.status),
    ['blocked', 'stopped'],
  )
})

test('a per-notice reason marks only the quiet alerts', () => {
  const rows = recordAlerts(
    [],
    [stock, { ...index, quiet: 'opening' }, { ...index, id: 3, quiet: 'small' }, { ...index, id: 4, quiet: 'merged' }],
    at,
    notice => notice.quiet,
  )
  assert.deepEqual(
    rows.map(row => row.status),
    ['merged', 'small', 'opening', undefined],
  )
})

test('报警历史直接保存播报状态键，显示时再查文案和颜色', () => {
  const key = 'ashboard:alert-history:2026-12-14'
  const prior = recordAlerts([], [stock], at, 'opening')
  recordAlerts(prior, [stock], at + 1, 'duplicate')
  assert.deepEqual(
    JSON.parse(localStorage.getItem(key)).data.map(row => row.status),
    ['duplicate', 'opening'],
  )
  const rows = readAlertHistory()
  assert.equal(speechStatusView(rows[1].status).text, '开盘静默')
  assert.deepEqual(speechStatusView(rows[0].status), { tone: 'warning', text: '跳过播报（同标的语音未播完）' })
  assert.deepEqual(speechStatusView('started'), { tone: 'success', text: '已播报' })
  assert.deepEqual(speechStatusView('playback'), { tone: 'error', text: '音频播放失败' })
  assert.equal(speechStatusView().text, '未记录结果')
})

test('the standalone alert renderer works before market metadata is initialized', () => {
  const event = { name: '平安银行', symbol: 'sz000001', label: '高位回落', direction: 'down' }
  const renderer = fileURLToPath(new URL('../scripts/render-alert.mjs', import.meta.url))
  // Run in a fresh process because tests/setup.mjs has already initialized marketMeta here.
  const html = execFileSync(process.execPath, [renderer], { input: JSON.stringify({ event, changePct: -1.5 }), encoding: 'utf8' })
  assert.ok(html.includes(noticeText(anomalyNotice(event, -1.5))))
  assert.match(html, /data-direction="down"/)
})
