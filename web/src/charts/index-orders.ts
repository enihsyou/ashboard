import type { FlowPoint, IndexOrders, PricePoint } from '../contract'
import type { PlotFrame } from './plot-layout'
import { formatPercent, formatPrice } from '../presentation.ts'
import { formatNetFlow, formatYuan } from '../market/amount.ts'
import { tradingMinute, tradingSeconds } from '../market/trading-time.ts'

const baselineMinutes = 5
const surgeMultiple = 2
const secondsPerMinute = 60
// One poll of slack on either side of a minute. Never bridge an outage.
const samplingTolerance = 20

function participation({ inflow, outflow, amount }: Pick<IndexOrders, 'amount' | 'inflow' | 'outflow'>) {
  return ((inflow + outflow) / 2 / amount) * 100
}

function interval(previous: IndexOrders, current: IndexOrders) {
  const seconds = tradingSeconds(current.sampled_at) - tradingSeconds(previous.sampled_at)
  if (Math.abs(seconds - secondsPerMinute) > samplingTolerance) return
  const inflow = current.inflow - previous.inflow
  const outflow = current.outflow - previous.outflow
  const amount = current.amount - previous.amount
  if (amount <= 0 || inflow < 0 || outflow < 0 || inflow > amount || outflow > amount) return
  return {
    rate: ((inflow + outflow) / 2) * (secondsPerMinute / seconds),
    net: (inflow - outflow) * (secondsPerMinute / seconds),
    share: participation({ inflow, outflow, amount }),
  }
}

/** 按实际采样间隔折算每分钟大单金额，与此前连续 5 分钟的中位数比较。采样中断后重建基准。 */
export function indexActivity(points: readonly FlowPoint[], symbol: string) {
  const minutes = new Map<string, { rate: number; net: number; share: number; multiple?: number }>()
  const recent: number[] = []
  let previous: IndexOrders | undefined
  let lastMinute: number | undefined
  let latest
  for (const point of points) {
    const sample = point.index_orders?.[symbol]
    const position = tradingMinute(point.time)
    const change = sample && previous && lastMinute === position - 1 && interval(previous, sample)
    lastMinute = position
    previous = sample
    if (sample) latest = { ...sample, time: point.time, share: participation(sample) }
    if (!change) {
      recent.length = 0
      continue
    }
    const median = recent.length === baselineMinutes ? recent.toSorted((a, b) => a - b)[Math.floor(baselineMinutes / 2)] : undefined
    const multiple = median ? change.rate / median : undefined
    minutes.set(point.time, { ...change, multiple })
    recent.push(change.rate)
    if (recent.length > baselineMinutes) recent.shift()
  }
  return { latest, minutes }
}

export type IndexActivity = ReturnType<typeof indexActivity>

// Scale area within each index so smaller markets remain legible.
const maxBubbleRadius = 17
const radiusHeightRatio = 0.085
const balancedOpacity = 0.12
const oneSidedOpacity = 0.44

export function orderBubbles(activity: IndexActivity, points: readonly PricePoint[], frame: PlotFrame) {
  const surges = []
  let peak = 0
  for (const [index, { time, price }] of points.entries()) {
    const minute = activity.minutes.get(time)
    if (minute?.multiple == null || minute.multiple < surgeMultiple) continue
    const { rate, net } = minute
    peak = Math.max(peak, rate)
    surges.push({ time, cx: frame.x(index), cy: frame.y(price), rate, strength: net / (2 * rate) })
  }
  const radius = Math.min(maxBubbleRadius, (frame.bottom - frame.top) * radiusHeightRatio)
  return surges.map(({ rate, strength, ...point }) => ({
    ...point,
    r: radius * Math.sqrt(rate / peak),
    strength,
    // Keep small imbalances visible without hiding the price line.
    fillOpacity: balancedOpacity + (oneSidedOpacity - balancedOpacity) * Math.sqrt(Math.abs(strength)),
  }))
}

export function orderDetails(activity: IndexActivity, time: string) {
  const minute = activity.minutes.get(time)
  if (!minute) {
    const latest = activity.latest
    if (!latest || latest.time !== time) return []
    return [
      { name: '累计大单占比', value: formatPercent(latest.share) },
      { name: '累计大单流入', value: formatYuan(latest.inflow) },
      { name: '累计大单流出', value: formatYuan(latest.outflow) },
    ]
  }
  return [
    { name: '大单参与占比', value: formatPercent(minute.share) },
    { name: '大单分钟均额', value: formatYuan(minute.rate) },
    { name: '大单分钟净额', value: formatNetFlow(minute.net) },
    ...(minute.multiple == null ? [] : [{ name: '较前 5 分钟中位数', value: formatPrice(minute.multiple) + ' 倍' }]),
  ]
}

export function orderSummary(activity: IndexActivity, time: string, prefix = '') {
  const minute = activity.minutes.get(time)
  if (minute) {
    return [
      { name: prefix + '大单占比', value: formatPercent(minute.share) },
      { name: prefix + '大单均额', value: formatYuan(minute.rate) },
    ]
  }
  const latest = activity.latest
  if (!latest || latest.time !== time) return []
  return [{ name: prefix + '累计大单占比', value: formatPercent(latest.share) }]
}
