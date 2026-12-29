import assert from 'node:assert/strict'
import test from 'node:test'
import { AlertBook } from '../src/alerts/alert-book.ts'
import { anomalyNotice } from '../src/alerts/alert-notice.ts'
import { AlertEngine } from '../src/alerts/alert-engine.ts'
import { AnnouncementScheduler, noticeSpeechKey } from '../src/alerts/announcement-scheduler.ts'
import { indexTargets } from '../src/alerts/target-catalog.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
const date = '2026-12-15'
const start = Date.parse(date + 'T10:00:00+08:00')
const stocks = [
  { symbol: 'sz000001', name: '平安银行', kind: 'stock' },
  { symbol: 'sh600000', name: '浦发银行', kind: 'stock' },
  { symbol: 'sz300750', name: '宁德时代', kind: 'stock' },
  { symbol: 'sh600519', name: '贵州茅台', kind: 'stock' },
  { symbol: 'sz002594', name: '比亚迪', kind: 'stock' },
]
const high = target => ({ id: target.symbol, kind: 'newHigh', target, enabled: true, minutes: 1, threshold: 0 })
const anomaly = (i, label) => anomalyNotice({ ...stocks[i], label, direction: 'up' })

function setup(t, targets = stocks, extra = []) {
  const original = globalThis.Audio
  t.after(() => {
    globalThis.Audio = original
  })
  const audio = {
    plays: 0,
    async play() {
      this.plays++
    },
    pause() {},
    async end() {
      this.onended()
      await tick()
    },
  }
  globalThis.Audio = class {
    constructor() {
      return audio
    }
  }
  const requests = []
  t.mock.method(
    globalThis,
    'fetch',
    (url, options) =>
      new Promise(resolve => {
        assert.equal(url, '/api/speech')
        requests.push({
          text: JSON.parse(options.body).text,
          signal: options.signal,
          async finish() {
            resolve(new Response('mp3'))
            await tick()
          },
        })
      }),
  )
  const batches = [],
    errors = []
  let rows = []
  const scheduler = new AnnouncementScheduler([], {
    notices: items => batches.push(items),
    history: entries => {
      rows = entries
    },
    failure: (id, message) => errors.push([id, message]),
  })
  scheduler.configure(true, 1.2)
  t.after(() => scheduler.dispose())
  const book = new AlertBook([...targets.map(high), ...extra], targets)
  const engine = new AlertEngine()
  const history = new Map(targets.map(item => [item.symbol, [{ time: '10:00', price: 100 }]]))
  function evaluate(at, prices, items = []) {
    const now = start + at * 1000
    const feed = { state: 'live', as_of: new Date(now).toISOString() }
    const index = indexTargets[0]
    const snapshot = {
      trade_date: date,
      phase: 'open',
      stocks: {},
      anomalies: { trade_date: date, items, feed },
      quotes: { [index.symbol]: { ...index, price: at ? 3010 : 3000, points: [{ time: '10:00', price: 3000 }], feed } },
    }
    const quotes = targets.map((item, i) => ({ ...item, price: prices[i] ?? 100, feed }))
    scheduler.accept(engine.evaluate(book, snapshot, { now, history, quotes }))
  }
  evaluate(0, [])
  return { scheduler, evaluate, audio, requests, batches, errors, history: () => rows }
}

test('silent market trends keep their history and leave the first audible group available', t => {
  const { scheduler, requests, history, batches } = setup(t, [])
  const engine = new AlertEngine()
  const book = new AlertBook([], [])
  const label = '低位反弹'
  const marketAnomalies = { enabled: true, types: [label], cooldownMinutes: null }
  function run(time, targets) {
    const now = Date.parse(`${date}T${time}+08:00`)
    const items = targets.map(stock => ({ ...stock, id: stock.symbol + time, time, label, direction: 'up' }))
    const anomalies = { trade_date: date, items, feed: { state: 'live' } }
    const snapshot = { trade_date: date, phase: 'open', anomalies, stocks: {}, quotes: {} }
    scheduler.accept(engine.evaluate(book, snapshot, { now, marketAnomalies }))
  }
  run('09:39:58', [])
  run('09:39:59', stocks)
  assert.equal(batches[0].length, stocks.length)
  assert.deepEqual(
    history().map(row => row.status),
    stocks.map(() => 'opening'),
  )
  assert.deepEqual(requests, [])
  run('09:40:00', stocks)
  assert.deepEqual(
    requests.map(r => r.text),
    ['浦发银行等5只低位反弹！'],
  )
  run('09:40:01', stocks)
  assert.equal(history().length, 2 * stocks.length)
})

test('merged 5-stock intraday breakout speech is not dropped when the lead stock already has active speech queued', async t => {
  const lead = { ...high(stocks[2]), id: 'lead-above', kind: 'above', threshold: 102 }
  const { evaluate, scheduler, audio, requests, batches, history } = setup(t, stocks, [lead])
  evaluate(120, [101, 101, 103, 102, 101])
  assert.deepEqual(
    requests.map(r => r.text),
    ['宁德时代，突破目标位！'],
  )
  assert.equal(noticeSpeechKey(batches[0][0]), 'sz300750')
  await requests[0].finish()
  assert.equal(audio.plays, 1)
  assert.equal(requests[1].text, '宁德时代等5只日内新高！')
  const group = batches[1]
  assert.equal(group.length, 5)
  assert.equal(group.at(-1).security.symbol, 'sz300750')
  assert.equal(noticeSpeechKey(group.at(-1)), 'merged:newHigh1:' + (start + 120_000))
  assert.ok(group.slice(0, 4).every(item => item.quiet === 'merged' && item.speechKey === undefined))
  assert.deepEqual(
    history().map(row => row.status),
    [undefined, ...Array(4).fill('merged'), 'started'],
  )
  scheduler.publish([{ ...batches[0][0], speech: '宁德时代，涨幅达标！' }])
  assert.equal(history()[0].status, 'duplicate')
  assert.equal(requests.length, 2)
  await requests[1].finish()
  assert.equal(audio.plays, 1)
  await audio.end()
  assert.equal(audio.plays, 2)
  assert.deepEqual(
    history().map(row => row.status),
    ['duplicate', 'started', ...Array(4).fill('merged'), 'started'],
  )
})

test('live anomalies and macro breakouts precede five waiting securities and never enter the merge', async t => {
  const { evaluate, audio, requests } = setup(t, stocks, [high(indexTargets[0])])
  const event = { ...stocks[0], id: 'a1', time: '10:02:00', direction: 'up', label: '快速拉升', value: null }
  evaluate(120, [101, 101, 103, 102, 101], [event])
  assert.deepEqual(
    requests.map(r => r.text),
    ['平安银行，快速拉升！'],
  )
  await requests[0].finish()
  assert.equal(requests[1].text, indexTargets[0].name + '，日内新高！')
  await requests[1].finish()
  await audio.end()
  assert.equal(requests[2].text, '宁德时代等5只日内新高！')
})

test('each slot settles one pending breakout at its latest price and starts its own cooldown', async t => {
  const { evaluate, audio, requests, batches } = setup(t, stocks.slice(0, 3))
  evaluate(120, [101, 101, 101])
  evaluate(122, [101, 100.4, 102])
  assert.equal(batches.length, 1)
  await requests[0].finish()
  assert.equal(batches[1][0].event, '日内高点，101，现价 100.4')
  assert.equal(batches[1][0].name, '浦发银行')
  await requests[1].finish()
  await audio.end()
  assert.equal(batches[2][0].event, '日内新高，102')
  await requests[2].finish()
  await audio.end()
  await audio.end()
  evaluate(240, [102, 102, 103])
  assert.deepEqual(
    batches
      .slice(3)
      .flat()
      .map(n => n.name),
    ['平安银行'],
  )
  await tick() // The leader reuses cached speech and opens the next slot on play().
  evaluate(242, [102, 102, 103])
  assert.equal(batches[4][0].name, '浦发银行')
})

test('a long ETF name falls back to a short summary and muting releases the entire pool individually', t => {
  const funds = stocks.map((_, i) => ({
    symbol: 'sh51030' + i,
    kind: 'etf',
    name: i ? '宽基ETF' + i : '沪深300增强策略ETF龙头',
  }))
  const { scheduler, evaluate, requests, history } = setup(t, funds)
  evaluate(120, [105, 101, 101, 101, 101])
  assert.equal(requests[0].text, '5只标的日内新高！')
  evaluate(240, [106, 102, 102, 102, 102])
  scheduler.configure(false, 1)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(history().length, 10)
  assert.ok(
    history()
      .slice(0, 5)
      .every(row => row.status === 'stopped' && row.kind === 'etf'),
  )
})

for (const i of [0, 1]) {
  test(`new anomalies from ${stocks[i].symbol} replace grouped backlog after the current sentence`, async t => {
    const { scheduler, requests, history, audio } = setup(t)
    scheduler.publish(['甲', '乙', '丙', '丁'].map(label => anomaly(0, label)))
    await requests[0].finish()
    await requests[1].finish()
    await audio.end()
    scheduler.publish([anomaly(i, '快速拉升'), anomaly(i, '高位回落')])
    assert.deepEqual(
      history().map(row => row.status),
      [undefined, undefined, 'replaced', 'replaced', 'started', 'started'],
    )
    assert.ok(requests.slice(2, 4).every(item => item.signal.aborted))
    for (const id of [4, 5]) {
      await requests[id].finish()
      await audio.end()
    }
    assert.equal(audio.plays, 4)
    assert.ok(
      history()
        .slice(0, 2)
        .every(row => row.status === 'started'),
    )
  })
}

test('separate anomaly batches form a group while ETF episodes, replay and config speech survive replacement', async t => {
  const { scheduler, requests, history, audio } = setup(t)
  scheduler.publish([anomaly(0, '甲')])
  await requests[0].finish()
  scheduler.publish([anomaly(0, '乙')])
  const normal = { name: 'ETF', direction: 'neutral', event: '放量', speech: '放量' }
  scheduler.publish([
    { ...normal, episode: 'first' },
    { ...normal, episode: 'second' },
  ])
  scheduler.publish([{ ...normal, tag: '回放' }, normal], { record: false })
  scheduler.publish([anomaly(1, '丙')])
  assert.equal(requests[1].signal.aborted, true)
  assert.equal(history().length, 5)
  for (const request of requests.slice(2)) {
    assert.equal(request.signal.aborted, false)
    await request.finish()
    await audio.end()
  }
  assert.equal(audio.plays, 6)
  assert.deepEqual(
    history().map(row => row.status),
    ['started', 'started', 'started', 'replaced', 'started'],
  )
})

test('autoplay rejection pauses the pool and unlocking resumes without replaying the blocked item', async t => {
  const { evaluate, scheduler, audio, requests, history, errors } = setup(t, stocks.slice(0, 2))
  const play = audio.play
  audio.play = async () => {
    throw new DOMException('blocked', 'NotAllowedError')
  }
  evaluate(120, [102, 101])
  await requests[0].finish()
  assert.equal(requests.length, 1)
  assert.equal(history()[0].status, 'blocked')
  assert.match(errors[0][1], /轻点看板/)
  audio.play = play
  scheduler.unlock()
  await tick()
  assert.equal(requests[1].text, '浦发银行，日内新高！')
  await requests[1].finish()
  assert.deepEqual(
    history().map(row => row.status),
    ['started', 'blocked'],
  )
})

test('anomaly replacement only drops queued alerts at or below incoming priority and never replaces level 0', async t => {
  const { scheduler, requests, history, audio } = setup(t)
  scheduler.publish([anomaly(0, '主力买入')])
  await requests[0].finish()
  scheduler.publish([
    anomaly(0, '逼近涨停'),
    { priority: 0, name: stocks[1].name, security: stocks[1], direction: 'up', event: '股价上穿10元', speech: '浦发银行，突破目标位！' },
    { priority: 1, name: stocks[2].name, security: stocks[2], direction: 'up', event: '5日新高，10.5', speech: '宁德时代，5日新高！' },
    { priority: 2, name: stocks[3].name, security: stocks[3], direction: 'up', event: '近5分钟上涨2%', speech: '贵州茅台，快速拉升！' },
    anomaly(0, '大单托盘'),
  ])
  // Lower-priority anomaly (level 4) cannot replace levels 0-2, only level 5.
  scheduler.publish([anomaly(0, '主力卖出')])
  assert.equal(requests[1].signal.aborted, false) // 逼近涨停 (2)
  assert.equal(requests[2].signal.aborted, false) // 价格穿越 (0)
  assert.equal(requests[3].signal.aborted, false) // 5日新高 (1)
  assert.equal(requests[4].signal.aborted, false) // 涨跌速 (2)
  assert.equal(requests[5].signal.aborted, true) // 大单托盘 (5)
  assert.equal(requests[6].signal.aborted, false) // 新主力卖出 (4)
  // Level 1 anomaly replaces levels 1-4 while keeping level 0 intact.
  scheduler.publish([anomaly(0, '封涨停板')])
  assert.equal(requests[1].signal.aborted, true) // 逼近涨停 (2)
  assert.equal(requests[2].signal.aborted, false) // 价格穿越 (0)
  assert.equal(requests[3].signal.aborted, true) // 5日新高 (1)
  assert.equal(requests[4].signal.aborted, true) // 涨跌速 (2)
  assert.equal(requests[6].signal.aborted, true) // 主力卖出 (4)
  assert.equal(requests[7].signal.aborted, false) // 封涨停板 (1)
  await requests[2].finish()
  await requests[7].finish()
  await audio.end()
  await audio.end()
  await audio.end()
  assert.deepEqual(
    history().map(row => [row.event, row.status]),
    [
      ['封涨停板', 'started'],
      ['主力卖出', 'replaced'],
      ['大单托盘', 'replaced'],
      ['近5分钟上涨2%', 'replaced'],
      ['5日新高，10.5', 'replaced'],
      ['股价上穿10元', 'started'],
      ['逼近涨停', 'replaced'],
      ['主力买入', 'started'],
    ],
  )
})

test('market anomalies yield to immediate alerts, precede intraday breakouts and merge 5+ same-type by ascending symbol', async t => {
  const { scheduler, audio, requests, batches, history } = setup(t)
  const mk = (symbol, name, label, priority, offsetSec) => {
    const at = start + offsetSec * 1000
    const notice = anomalyNotice({ symbol, name, kind: 'stock', id: symbol + offsetSec, time: '10:01:00', label, direction: 'up' })
    return { at, notice, label, symbol, priority }
  }
  const immediateNotice = { at: start + 1000, notice: anomaly(0, '封涨停板') }
  let settled = false
  const candidate = {
    at: start + 2000,
    dueAt: start + 2000,
    eventKey: 'newHigh1',
    ratio: 0.02,
    notice: {
      priority: 5,
      name: '浦发银行',
      security: stocks[1],
      direction: 'up',
      event: '日内新高，10.5',
      speech: '浦发银行，日内新高！',
    },
    settle() {
      settled = true
    },
  }
  const batch = [
    mk('sz300750', '宁德时代', '封涨停板', 1, 10),
    mk('sh600000', '浦发银行', '封涨停板', 1, 12),
    mk('sh600519', '贵州茅台', '封涨停板', 1, 11),
    mk('sz000001', '平安银行', '封涨停板', 1, 13),
    mk('sz002594', '比亚迪', '封涨停板', 1, 14),
  ]
  scheduler.accept({ immediate: [immediateNotice], marketAnomalies: batch, candidates: [candidate], anomalies: [] })
  // Immediate watched anomaly plays first.
  assert.deepEqual(
    requests.map(r => r.text),
    ['平安银行，封涨停板！'],
  )
  assert.equal(settled, false)
  await requests[0].finish()
  // Next slot releases the merged market anomaly group (preceding intraday breakout), led by lowest symbol sh600000.
  assert.equal(requests[1].text, '浦发银行等5只封涨停板！')
  assert.equal(settled, false)
  const mergedBatch = batches[1]
  assert.equal(mergedBatch.length, 5)
  assert.equal(mergedBatch.at(-1).security.symbol, 'sh600000')
  assert.equal(noticeSpeechKey(mergedBatch.at(-1)), 'merged-anomaly:封涨停板:' + (start + 14_000))
  assert.ok(mergedBatch.slice(0, 4).every(item => item.quiet === 'merged'))
  await requests[1].finish()
  await audio.end()
  // After market anomaly pool drains, intraday breakout releases.
  assert.equal(settled, true)
  assert.equal(requests[2].text, '浦发银行，日内新高！')
  assert.ok(history().some(row => row.status === 'merged'))
})

test('market anomaly pool prioritizes higher priority, larger merge group and earliest arrival, and falls back over 20 chars', async t => {
  const { scheduler, audio, requests } = setup(t)
  const mk = (symbol, name, label, priority, offsetSec) => {
    const at = start + offsetSec * 1000
    const notice = anomalyNotice({ symbol, name, kind: 'stock', id: symbol + offsetSec, time: '10:01:00', label, direction: 'up' })
    return { at, notice, label, symbol, priority }
  }
  const longLeadGroup = [
    mk('sh600001', '中国国际金融股份有限公司龙头', '打开涨停', 1, 20),
    mk('sh600002', '甲股', '打开涨停', 1, 21),
    mk('sh600003', '乙股', '打开涨停', 1, 22),
    mk('sh600004', '丙股', '打开涨停', 1, 23),
    mk('sh600005', '丁股', '打开涨停', 1, 24),
  ]
  const lowerPriorityLargerGroup = [
    mk('sz000001', '一', '急速拉升', 3, 1),
    mk('sz000002', '二', '急速拉升', 3, 2),
    mk('sz000003', '三', '急速拉升', 3, 3),
    mk('sz000004', '四', '急速拉升', 3, 4),
    mk('sz000005', '五', '急速拉升', 3, 5),
    mk('sz000006', '六', '急速拉升', 3, 6),
  ]
  const singleHigh = mk('sz000010', '单股高优', '封跌停板', 1, 50)
  const singleLow = mk('sz000011', '单股低优', '主力买入', 4, 5)
  scheduler.accept({
    immediate: [],
    marketAnomalies: [...lowerPriorityLargerGroup, ...longLeadGroup, singleLow, singleHigh],
    candidates: [],
    anomalies: [],
  })
  // Priority 1 mergeable group wins over larger priority 3 group; long lead name falls back to count summary.
  assert.equal(requests[0].text, '5只标的打开涨停！')
  await requests[0].finish()
  // Next, the priority 3 mergeable group releases.
  assert.equal(requests[1].text, '一等6只急速拉升！')
  await requests[1].finish()
  await audio.end()
  // No more mergeable groups: single priority 1 wins over earlier priority 4.
  assert.equal(requests[2].text, '单股高优，封跌停板！')
  await requests[2].finish()
  await audio.end()
  assert.equal(requests[3].text, '单股低优，主力买入！')
})

test('muting flushes market anomaly pool chronologically without merging and clear empties it', t => {
  const { scheduler, requests, batches, history } = setup(t)
  const mk = (symbol, name, offsetSec) => {
    const at = start + offsetSec * 1000
    const notice = anomalyNotice({
      symbol,
      name,
      kind: 'stock',
      id: symbol + offsetSec,
      time: '10:01:00',
      label: '封涨停板',
      direction: 'up',
    })
    return { at, notice, label: '封涨停板', symbol, priority: 1 }
  }
  scheduler.configure(false, 1.2)
  const items = [
    mk('sz300005', '五股', 5),
    mk('sh600001', '一股', 1),
    mk('sz000003', '三股', 3),
    mk('sh600002', '二股', 2),
    mk('sz000004', '四股', 4),
  ]
  scheduler.accept({ immediate: [], marketAnomalies: items, candidates: [], anomalies: [] })
  assert.equal(requests.length, 0)
  assert.deepEqual(
    batches[0].map(n => n.name),
    ['一股', '二股', '三股', '四股', '五股'],
  )
  assert.ok(history().every(row => row.status === 'stopped'))

  // Re-enable voice, fill pool while busy, then clear() drops queued pool items.
  scheduler.configure(true, 1.2)
  scheduler.publish([anomaly(0, '封涨停板')])
  scheduler.accept({ immediate: [], marketAnomalies: [mk('sz000009', '清空股', 9)], candidates: [], anomalies: [] })
  scheduler.clear()
  scheduler.configure(false, 1.2)
  assert.equal(batches.length, 2) // only the initial muted flush + the publish(anomaly(0)), not 清空股
})

test('a synchronized ETF alert replaces only matching unplayed episodes', async t => {
  const { scheduler, requests, history } = setup(t)
  const notice = episode => ({ episode, name: episode, speech: episode, event: '放量', direction: 'neutral' })
  scheduler.publish(['a', 'b', 'other'].map(notice))
  await requests[0].finish()
  scheduler.publish([{ ...notice('group'), mergedEpisodes: ['a', 'b', 'c'] }])
  assert.deepEqual(
    requests.map(item => item.signal.aborted),
    [false, true, false, false],
  )
  assert.equal(history().find(row => row.name === 'b').status, 'merged')
  assert.equal(history().find(row => row.name === 'a').status, 'started')
})
