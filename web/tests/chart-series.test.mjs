import assert from 'node:assert/strict'
import test from 'node:test'
import { breadthSegments, breadthSeries, distributionAxis } from '../src/charts/breadth-layout.ts'
import { indexActivity, indexDetails, orderBubbles, orderDetails, orderSummary } from '../src/charts/index-orders.ts'
import {
  fundingSeries,
  remainingNet,
  fundingPoints,
  turnoverChangeAmount,
  turnoverView,
  visibleFundingSeries,
} from '../src/charts/capital-series.ts'
import { formatEtfPrice } from '../src/charts/chart-labels.ts'
import { prepareSeries } from '../src/charts/series-layout.ts'

test('开盘和首分钟可分别悬停，成交额只归首分钟，动量为零时仍展示', () => {
  const points = [
    { time: '09:30', price: 100, high: 100, low: 100 },
    { time: '09:31', price: 101, high: 102, low: 99, amount: 1e8, momentum: 0 },
  ]
  const { frame, volume } = prepareSeries(
    {
      points,
      preset: 'full',
      session: 'CN',
      format: String,
      series: [{ label: '指数', color: 'accent', value: point => point.price }],
      bottomBars: { label: '成交额', value: point => point.amount ?? null, color: () => 'up' },
    },
    720,
    300,
    [],
  )
  assert.deepEqual(frame.positions, [0, 1])
  assert.deepEqual(volume.values, [null, 1e8])
  const activity = indexActivity([], '')
  const hover = i => indexDetails(points[frame.indexAt(frame.x(i))], activity, price => price - 100 + '%')
  assert.deepEqual(
    hover(0).map(row => row.value),
    ['0%'],
  )
  assert.deepEqual(
    hover(1).map(row => row.value),
    ['1%', '0.00', '1.00亿元'],
  )
})

test('涨跌幅分布按档位定位零轴、刻度与统计线，两端溢出档可查看但不画刻度', () => {
  for (const width of [120, 300]) {
    const axis = distributionAxis(23, width)
    const ticks = Array.from({ length: 23 }, (_, i) => i).filter(axis.showTick)
    assert.deepEqual(ticks, width === 120 ? [1, 11, 21] : [1, 6, 11, 16, 21])
    assert.equal(axis.markerX(0), axis.x(axis.center))
    assert.equal(axis.markerX(1.5), axis.x(12.5))
    assert.equal(axis.indexAt(axis.markerX(-50)), 0)
    assert.equal(axis.indexAt(axis.markerX(50)), 22)
    assert.equal(axis.indexAt(0), undefined)
  }
})

test('涨跌平面积图保留午休衔接与缺分钟，家数超出总数时退回折线', () => {
  const points = ['11:30', '13:01', '13:03'].map(time => ({ time, movers: { up: 35, down: 55 }, limits: { up: 8, down: 0 } }))
  const stacked = breadthSeries(points, 100, true, true)
  assert.equal(stacked.stacked, true)
  assert.deepEqual(
    stacked.tipSeries.map(item => item.value(points[0])),
    [35, 10, 55, 8, 0],
  )
  const { frame } = prepareSeries({ ...stacked, points, preset: 'full', session: 'CN', format: String }, 245, 120, [])
  const segments = breadthSegments(points, frame)
  assert.equal(segments.length, 2)
  assert.deepEqual(
    segments.map(({ left, right }) => [left, right]),
    [
      [frame.xPosition(119), frame.xPosition(121)],
      [frame.xPosition(122), frame.xPosition(123)],
    ],
  )
  assert.equal(segments[0].up, '121 35 122 35 123 35')
  assert.equal(segments[0].down, '121 45 122 45 123 45')
  const fallback = breadthSeries(points, 80, true, true)
  assert.equal(fallback.stacked, false)
  assert.equal(fallback.domain, undefined)
  assert.deepEqual(
    fallback.series.map(item => item.value(points[0])),
    [35, 55, 8, 0],
  )
  assert.deepEqual(breadthSeries(points, 100, false, false).domain, [0, 100])
})

test('成交额只在可比较时切换视图，缺当日行情的分钟仍可查看上日累计额', () => {
  const previous = { time: '11:30', today: null, previous: 125e8, minute: null, minute_change: null }
  const current = { time: '11:29', today: 120e8, previous: 100e8, minute: 5e8, minute_change: -2e8 }
  const amounts = turnoverView([previous], false)
  assert.equal(amounts.comparable, false)
  assert.deepEqual(
    amounts.series.map(item => item.value(previous)),
    [null, 125e8],
  )
  assert.deepEqual(amounts.detail(previous), [])
  const percent = turnoverView([current, previous], false)
  assert.equal(percent.comparable, true)
  assert.equal(percent.format(percent.series[0].value(current)), '+20.00%')
  assert.equal(percent.format(0), '0%')
  assert.deepEqual(percent.detail(previous), [
    { name: '当日', value: '—' },
    { name: '上一交易日', value: '125 亿' },
  ])
  assert.deepEqual(
    percent.detail(current).map(row => [row.value, Boolean(row.gap)]),
    [
      ['120 亿', false],
      ['100 亿', false],
      ['+20 亿', false],
      ['5 亿', true],
      ['-2 亿', false],
    ],
  )
  assert.equal(turnoverChangeAmount(previous), null)
  assert.deepEqual(turnoverView([current], true).detail(current), percent.detail(current).slice(2))
})

test('资金流只与前一交易分钟比较，ETF 明细与日 K 使用相同精度', () => {
  const points = ['11:30', '13:01', '13:03', '13:04'].map((time, i) => ({ time, market: { main_net: 100 - i } }))
  assert.deepEqual(
    fundingPoints(points).map(p => p.minuteChange),
    [null, -1, null, -1],
  )
  assert.equal(formatEtfPrice(2.15), '2.150')
  assert.equal(formatEtfPrice(null), '—')
})

test('资金图叠加沪深 300 黄线，缺失不按零计算，午休两侧连续', () => {
  assert.deepEqual(
    fundingSeries.slice(0, 2).map(s => ({ color: s.color, behind: !!s.behind })),
    [
      { color: 'accent', behind: false },
      { color: 'amber', behind: true },
    ],
  )
  assert.equal(fundingSeries.filter(s => s.color === 'amber').length, 1)
  const rows = fundingPoints([
    { time: '11:30', market: { main_net: 60 }, hs300_net: 20 },
    { time: '13:01', market: { main_net: 30 }, hs300_net: 40 },
    { time: '13:02', market: { main_net: 40 } },
    { time: '13:03', market: { main_net: 5 }, hs300_net: 0 },
    { time: '13:05', market: { main_net: 6 }, hs300_net: 3 },
  ])
  const { paths } = prepareSeries(
    { points: rows, series: visibleFundingSeries(false), preset: 'full', session: 'CN', format: String },
    245,
    120,
    [],
  )
  assert.deepEqual(
    paths.map(path => path.item.color),
    ['amber', 'accent'],
  )
  assert.deepEqual(
    visibleFundingSeries(true).map(s => ({ color: s.color, behind: !!s.behind, width: s.width })),
    [
      { color: 'up', behind: false, width: undefined },
      { color: 'muted', behind: false, width: undefined },
      { color: 'violet', behind: false, width: undefined },
      { color: 'down', behind: false, width: undefined },
    ],
  )
  assert.deepEqual(
    rows.map(point => [fundingSeries[1].value(point), remainingNet(point)]),
    [
      [20, 40],
      [40, -10],
      [null, null],
      [0, 5],
      [3, 3],
    ],
  )
  assert.deepEqual(
    rows.map(p => [p.hs300Change, p.restChange]),
    [
      [null, null],
      [20, -50],
      [null, null],
      [null, null],
      [null, null],
    ],
  )
})

function order(time, sampled_at, amount, inflow, outflow) {
  return { time, index_orders: { sh000001: { sampled_at, amount, inflow, outflow } } }
}

function orderSamples() {
  const start = (9 * 60 + 31) * 60
  const rows = Array.from({ length: 6 }, (_, i) => order('09:' + (31 + i), start + i * 60, (i + 1) * 100, (i + 1) * 20, (i + 1) * 30))
  rows.push(order('09:37', start + 6 * 60, 700, 180, 220))
  return rows
}

test('指数大单以两侧均额计算参与占比，当前分钟达到前五个样本中位数两倍才标记', () => {
  const rows = orderSamples()
  const activity = indexActivity(rows, 'sh000001')
  assert.equal(activity.minutes.has('09:31'), false)
  assert.deepEqual(activity.minutes.get('09:37'), { rate: 50, net: 20, share: 50, multiple: 2 })
  assert.equal(activity.latest.share, (200 / 700) * 100)
  assert.equal(indexActivity(rows, 'sz399001').minutes.size, 0)
  assert.equal(orderDetails(activity, '09:37').at(-1).value, '2.00 倍')
  assert.deepEqual(
    orderSummary(activity, '09:37', '沪深 300 ').map(row => row.name),
    ['沪深 300 大单占比', '沪深 300 大单均额'],
  )
})

test('放量气泡按指数点位逐分钟重叠，面积随均额变化，净额为零仍保留', () => {
  const rows = orderSamples()
  const start = (9 * 60 + 38) * 60
  rows.push(order('09:38', start, 1000, 380, 420), order('09:39', start + 60, 1100, 410, 490), order('09:40', start + 120, 1200, 460, 540))
  const activity = indexActivity(rows, 'sh000001')
  const prices = [3490, 3500, 3500, 3495, 3498]
  const points = rows.slice(-5).map(({ time }, i) => ({ time, price: prices[i], amount: 500 }))
  const { frame } = prepareSeries(
    {
      points,
      preset: 'full',
      session: 'CN',
      format: String,
      series: [{ label: '指数', color: 'accent', value: point => point.price }],
      bottomBars: { label: '成交额', value: point => point.amount, color: () => 'up' },
    },
    580,
    240,
    [],
  )
  const bubbles = orderBubbles(activity, points, frame)
  assert.deepEqual(
    bubbles.map(b => b.time),
    ['09:37', '09:38', '09:39'],
  )
  assert.deepEqual(
    bubbles.map(b => [b.cx, b.cy]),
    [1, 2, 3].map(i => [frame.x(i), frame.y(points[i].price)]),
  )
  assert.deepEqual(
    bubbles.map(b => b.strength),
    [0.2, 0, -0.4],
  )
  assert.equal(bubbles[1].r, 2 * bubbles[0].r)
  assert.equal(bubbles[2].r, bubbles[0].r)
  assert.ok(bubbles[0].cx + bubbles[0].r > bubbles[1].cx)
  assert.ok(bubbles[1].fillOpacity > 0 && bubbles[1].fillOpacity < bubbles[0].fillOpacity)
  assert.ok(bubbles[0].fillOpacity < bubbles[2].fillOpacity && bubbles[2].fillOpacity < 1)
  assert.deepEqual(orderBubbles(activity, points.slice(-1), frame), [])
})

test('指数大单按交易时间跨午休连续计算，延续前五分钟中位数基线', () => {
  const morningStart = (11 * 60 + 25) * 60
  const rows = Array.from({ length: 6 }, (_, i) =>
    order('11:' + (25 + i), morningStart + i * 60, (i + 1) * 100, (i + 1) * 20, (i + 1) * 30),
  )
  rows.push(order('13:01', (13 * 60 + 1) * 60, 700, 180, 220))
  const activity = indexActivity(rows, 'sh000001')
  assert.deepEqual(activity.minutes.get('13:01'), { rate: 50, net: 20, share: 50, multiple: 2 })
  assert.equal(orderDetails(activity, '13:01').at(-1).value, '2.00 倍')
})

test('指数大单按采样时长折算，断采、零成交、快照回退和过短区间不标记', () => {
  const rows = [
    order('11:29', 41330, 100, 20, 30),
    order('11:30', 41380, 200, 50, 40),
    order('13:01', 46840, 400, 70, 80),
    { time: '13:02', index_orders: null },
    order('13:03', 46955, 500, 110, 100),
    order('13:04', 47015, 500, 110, 100),
    order('13:05', 47075, 550, 90, 130),
    order('13:06', 47110, 600, 100, 150),
  ]
  const { minutes } = indexActivity(rows, 'sh000001')
  assert.deepEqual([...minutes.keys()], ['11:30', '13:01'])
  assert.equal(minutes.get('11:30').rate, 24)
  assert.equal(minutes.get('13:01').rate, 30)
})

test('分布图峰值和涨跌幅分别预留半个标签宽度，不改变柱子与指针位置', () => {
  const count = { width: 44, height: 16 }
  const percent = { width: 40, height: 16 }
  const axis = distributionAxis(23, 180, { count, percent })
  assert.equal(axis.tickX(0, 'count'), 24)
  assert.equal(axis.tickX(1), 22)
  assert.equal(axis.tickX(21), 158)
  assert.equal(axis.tickX(22, 'count'), 156)
  assert.equal(axis.x(0), distributionAxis(23, 180).x(0))
  assert.equal(axis.indexAt(axis.x(22)), 22)
  assert.equal(axis.showTick(6), false)
  assert.equal(axis.showTick(1), true)
  const narrow = distributionAxis(23, 120, { count, percent })
  assert.equal(narrow.showTick(1), false)
  assert.equal(narrow.showTick(11), true)
})
