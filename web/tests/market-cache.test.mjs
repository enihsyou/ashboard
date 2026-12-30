import assert from 'node:assert/strict'
import test from 'node:test'
import { flushTelemetry } from '../src/telemetry.ts'
import { clearMarketCache, readTurnover, readSnapshot, saveTurnover, saveSnapshot } from '../src/market/market-cache.ts'
import {
  compactIntradayAnomalies,
  intradayHistory,
  readIntradayAnomalies,
  recordIntradayAnomalies,
} from '../src/market/intraday-history.ts'
import { DatedLog } from '../src/storage.ts'

test.beforeEach(t => {
  const entries = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return entries.size
      },
      key: index => [...entries.keys()][index] ?? null,
      getItem: key => entries.get(key) ?? null,
      setItem: (key, value) => entries.set(key, value),
      removeItem: key => entries.delete(key),
    },
  })
  t.after(() => {
    delete globalThis.localStorage
  })
  clearMarketCache()
  t.mock.method(Date, 'now', () => Date.parse('2026-12-14T09:30:00+08:00'))
})

const feed = { state: 'live', as_of: null }
const friday = {
  source: 'test',
  generated_at: '2026-12-11T15:00:00+08:00',
  phase: 'closed',
  trade_date: '2026-12-11',
  previous_trade_date: '2026-12-10',
  quotes: {},
  charts: {},
  stocks: {},
  index_funding: {},
  breadth: { feed, movers: { up: 1800, down: 0 } },
  funding: { feed },
  anomalies: { feed, items: [] },
  rankings: { feed, rising: [], falling: [] },
}
const point = { time: '09:31', total: 50, minute: 50, minute_change: null }

test('clearing market data removes dated histories but leaves preferences, legacy configs and statistics intact', () => {
  const tradeDate = friday.trade_date
  localStorage.setItem('ashboard:config:v5', '{"version":5,"theme":"dark"}')
  localStorage.setItem('ashboard:config:v4', '{"version":4,"theme":"light"}')
  saveSnapshot(friday)
  saveTurnover(tradeDate, [point])
  const historyKeys = ['ashboard:alert-history:2026-12-11', 'ashboard:intraday-anomalies:2026-12-14']
  for (const key of historyKeys) localStorage.setItem(key, '{}')
  localStorage.setItem('ashboard:diagnostics:v2', '{}')
  clearMarketCache()
  assert.equal(readSnapshot(), undefined)
  assert.equal(readTurnover(tradeDate), undefined)
  assert.equal(localStorage.getItem('ashboard:config:v5'), '{"version":5,"theme":"dark"}')
  assert.equal(localStorage.getItem('ashboard:config:v4'), '{"version":4,"theme":"light"}')
  for (const key of historyKeys) assert.equal(localStorage.getItem(key), null)
  assert.ok(localStorage.getItem('ashboard:diagnostics:v2'))
})

test('date buckets prune by trading date, including late backfills, without touching unrelated keys', () => {
  const log = DatedLog({ prefix: 'test:history', maxDays: 2, validate: Array.isArray })
  localStorage.setItem('test:history:metadata', 'untouched')
  localStorage.setItem('test:history-other:2026-12-11', 'untouched')
  assert.throws(() => log.write('2026-99-99', [1]), /日期无效/)
  log.write('2026-12-11', [1])
  log.write('2026-12-14', [2])
  log.write('2026-12-15', [3])
  log.write('2026-12-10', [0])
  log.write('2026-12-14', [4])
  assert.equal(log.read('2026-12-11'), undefined)
  assert.equal(log.read('2026-12-10'), undefined)
  assert.deepEqual(log.dates(), ['2026-12-15', '2026-12-14'])
  assert.deepEqual(log.read('2026-12-14'), [4])
  assert.deepEqual(log.read('2026-12-15'), [3])
  log.clear()
  assert.deepEqual(log.dates(), [])
  assert.equal(localStorage.getItem('test:history:metadata'), 'untouched')
  assert.equal(localStorage.getItem('test:history-other:2026-12-11'), 'untouched')
})

test('列出日期和读取最新缓存只看保留范围，主动清理时才移除全部日期', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const log = DatedLog({ prefix: 'test:history', maxDays: 1, validate: Array.isArray })
  const older = 'test:history:2026-12-11'
  const newer = 'test:history:2026-12-14'
  localStorage.setItem(older, '{"version":1,"data":[1]}')
  localStorage.setItem(newer, '{')
  assert.deepEqual(log.dates(), ['2026-12-14'])
  assert.equal(log.latest(), undefined)
  assert.equal(warn.mock.callCount(), 1)
  assert.equal(localStorage.getItem(newer), '{')
  assert.deepEqual(log.read('2026-12-11'), [1])
  log.clear()
  assert.equal(localStorage.getItem(older), null)
  assert.equal(localStorage.getItem(newer), null)
})

test('intraday history isolates invalid dates and stores more than 100 rows per day', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const older = '2026-12-11'
  const newer = '2026-12-14'
  const item = {
    id: 'intraday-high',
    symbol: 'sz000001',
    name: '平安银行',
    time: '10:00:06',
    kind: 'stock',
    eventKey: 'newHigh1',
    value: '12.34',
  }
  intradayHistory.write(older, [item])
  assert.deepEqual(intradayHistory.read(older), [item])
  assert.equal(intradayHistory.read(newer), undefined)
  const items = Array.from({ length: 101 }, (_, i) => ({ ...item, id: 'intraday-high-' + i }))
  intradayHistory.write(newer, items)
  assert.deepEqual(intradayHistory.read(newer), items)
  localStorage.setItem('ashboard:intraday-anomalies:' + newer, '{')
  assert.equal(intradayHistory.read(newer), undefined)
  assert.deepEqual(intradayHistory.read(older), [item])
  for (const eventKey of [undefined, 'unknown', 'constructor']) {
    const raw = intradayHistory.write(newer, [{ ...item, eventKey, label: '日内新高', direction: 'up' }])
    assert.equal(readIntradayAnomalies(newer), undefined)
    assert.equal(localStorage.getItem('ashboard:intraday-anomalies:' + newer), raw)
  }
  assert.equal(warn.mock.callCount(), 4)
})

test('复盘按事件键还原名称和方向，同名异动只对日内新高应用冷却', () => {
  const date = '2026-12-25'
  const item = (time, eventKey, direction) => ({
    id: 'intraday-' + time,
    symbol: 'sz000001',
    name: '平安银行',
    kind: 'stock',
    time,
    label: '同名事件',
    direction,
    value: '12.34',
    eventKey,
  })
  recordIntradayAnomalies(date, [
    item('10:00:00', 'newHigh1', 'up'),
    item('10:01:00', 'newHigh1', 'up'),
    item('10:01:10', 'highPoint', 'down'),
    item('10:01:20', 'pullback', 'down'),
    item('10:01:30', 'newHigh5', 'up'),
  ])
  assert.ok(intradayHistory.read(date).every(row => !('label' in row) && !('direction' in row)))
  assert.deepEqual(
    readIntradayAnomalies(date).map(({ time, label, direction }) => [time, label, direction]),
    [
      ['10:01:30', '5日新高', 'up'],
      ['10:01:20', '冲高回落', 'down'],
      ['10:01:10', '日内高点', 'down'],
      ['10:00:00', '日内新高', 'up'],
    ],
  )
})

test('intraday anomaly compaction collapses burst repeats across reloads and lunch', () => {
  const day = '2026-12-24'
  const low = (symbol, name, time, value) => ({
    id: `intraday-${symbol}-newLow-${time}-${value}`,
    symbol,
    name,
    time,
    kind: 'stock',
    label: '日内新低',
    eventKey: 'newLow1',
    direction: 'down',
    value,
  })
  const high = (symbol, name, time, value) => ({
    id: `intraday-${symbol}-newHigh-${time}-${value}`,
    symbol,
    name,
    time,
    kind: 'stock',
    label: '日内新高',
    eventKey: 'newHigh1',
    direction: 'up',
    value,
  })
  const burst = [
    low('sh601138', '工业富联', '13:08:00', '36.35'),
    low('sh601138', '工业富联', '13:07:02', '36.38'),
    low('sh601138', '工业富联', '13:06:59', '36.41'),
    low('sh601138', '工业富联', '13:06:00', '36.47'),
    low('sz002384', '东山精密', '13:07:00', '66.54'),
    low('sz002384', '东山精密', '13:06:30', '66.82'),
    high('sh601138', '工业富联', '13:06:40', '37.10'),
    low('sh601138', '工业富联', '13:01:30', '36.48'),
    low('sh601138', '工业富联', '13:00:30', '36.49'),
    low('sh601138', '工业富联', '11:29:30', '36.50'),
  ]
  recordIntradayAnomalies(day, burst)
  const compacted = readIntradayAnomalies(day)
  assert.deepEqual(
    compacted.map(({ symbol, direction, time }) => [symbol, direction, time]),
    [
      ['sh601138', 'down', '13:08:00'],
      ['sh601138', 'up', '13:06:40'],
      ['sz002384', 'down', '13:06:30'],
      ['sh601138', 'down', '13:06:00'],
      ['sh601138', 'down', '13:01:30'],
      ['sh601138', 'down', '11:29:30'],
    ],
  )
  assert.equal(intradayHistory.read(day).length, compacted.length)
  assert.deepEqual(compactIntradayAnomalies([...compacted, low('sh601138', '工业富联', '13:08:30', '36.30')]), compacted)
  // Recording a fresh session event merges into persisted history without erasing earlier review entries.
  recordIntradayAnomalies(day, [low('sh601138', '工业富联', '13:08:30', '36.30')])
  assert.deepEqual(readIntradayAnomalies(day), compacted)
  const later = low('sh601138', '工业富联', '13:35:00', '36.10')
  recordIntradayAnomalies(day, [later])
  assert.deepEqual(readIntradayAnomalies(day), [later, ...compacted])
  // Non-intraday-extreme stock alerts persist alongside extremes without 2-minute suppression.
  const extras = [
    {
      id: 'intraday-sh601138-flip-down-13:35:10-36.00',
      symbol: 'sh601138',
      name: '工业富联',
      time: '13:35:10',
      kind: 'stock',
      label: '由涨转跌',
      eventKey: 'flipDown',
      direction: 'down',
      value: '36',
    },
    {
      id: 'intraday-sh601138-below-13:35:20-35.90',
      symbol: 'sh601138',
      name: '工业富联',
      time: '13:35:20',
      kind: 'stock',
      label: '跌破目标位',
      eventKey: 'below',
      direction: 'down',
      value: '35.9',
    },
    {
      id: 'intraday-sh601138-newLow-5日新低-13:35:30-35.80',
      symbol: 'sh601138',
      name: '工业富联',
      time: '13:35:30',
      kind: 'stock',
      label: '5日新低',
      eventKey: 'newLow5',
      direction: 'down',
      value: '35.8',
    },
  ]
  recordIntradayAnomalies(day, extras)
  assert.deepEqual(
    readIntradayAnomalies(day)
      ?.slice(0, 4)
      .map(({ label, time }) => [label, time]),
    [
      ['5日新低', '13:35:30'],
      ['跌破目标位', '13:35:20'],
      ['由涨转跌', '13:35:10'],
      ['日内新低', '13:35:00'],
    ],
  )
})

test('snapshot and turnover keep one trading date each and expire after eight calendar days', t => {
  saveSnapshot(friday)
  saveSnapshot({ trade_date: null })
  assert.deepEqual(readSnapshot(), friday)
  saveTurnover(friday.trade_date, [point])
  assert.equal(readTurnover(friday.trade_date).points[0].total, 50)
  assert.equal(readTurnover('2026-12-14'), undefined)
  saveSnapshot({ ...friday, trade_date: '2026-12-14' })
  saveTurnover('2026-12-14', [{ ...point, total: 80 }])
  assert.equal(localStorage.getItem('ashboard:snapshot:2026-12-11'), null)
  assert.equal(localStorage.getItem('ashboard:previousTurnover:2026-12-11'), null)
  assert.equal(readSnapshot().trade_date, '2026-12-14')
  assert.equal(readTurnover('2026-12-14').points[0].total, 80)
  flushTelemetry()
  const warn = t.mock.method(console, 'warn', () => {})
  Date.now.mock.mockImplementation(() => Date.parse('2026-12-22T00:00:00+08:00'))
  assert.equal(readSnapshot(), undefined)
  assert.equal(readTurnover('2026-12-14'), undefined)
  assert.equal(warn.mock.callCount(), 2)
  assert.ok(localStorage.getItem('ashboard:snapshot:2026-12-14'))
  assert.ok(localStorage.getItem('ashboard:previousTurnover:2026-12-14'))
  assert.ok(localStorage.getItem('ashboard:diagnostics:v2'))
})

test('未来日期的快照留在原处，后续有效快照仍能写入和读取', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const key = 'ashboard:snapshot:2026-12-15'
  const raw = JSON.stringify({ version: 1, data: { ...friday, trade_date: '2026-12-15' } })
  localStorage.setItem(key, raw)
  assert.equal(readSnapshot(), undefined)
  assert.equal(warn.mock.callCount(), 1)
  assert.equal(localStorage.getItem(key), raw)
  saveSnapshot(friday)
  assert.deepEqual(readSnapshot(), friday)
})

test('快照内容与键上的交易日不符时只警告，写入同日快照后可正常读取', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const key = 'ashboard:snapshot:2026-12-14'
  const raw = JSON.stringify({ version: 1, data: friday })
  localStorage.setItem(key, raw)
  assert.equal(readSnapshot(), undefined)
  assert.equal(warn.mock.callCount(), 1)
  assert.equal(localStorage.getItem(key), raw)
  const monday = { ...friday, trade_date: '2026-12-14' }
  saveSnapshot(monday)
  assert.deepEqual(readSnapshot(), monday)
})

test('malformed cache buckets cannot seed the dashboard', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  saveSnapshot({ ...friday, rankings: null })
  saveTurnover(friday.trade_date, [{ ...point, total: 'invalid' }])
  assert.equal(readSnapshot(), undefined)
  assert.equal(readTurnover(friday.trade_date), undefined)
  assert.equal(warn.mock.callCount(), 2)
})

test('missing storage does not interrupt market updates or cache clearing', t => {
  t.mock.method(console, 'warn', () => {})
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('blocked')
    },
  })
  saveSnapshot(friday)
  saveTurnover(friday.trade_date, [point])
  assert.equal(readSnapshot(), undefined)
  assert.equal(readTurnover(friday.trade_date), undefined)
  clearMarketCache()
})
