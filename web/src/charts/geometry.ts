import { marketMeta } from '../market/market-meta.ts'
import { beijingTime, minutesPerDay } from '../market/market-time.ts'

export { beijingTime }

export interface TimedPoint {
  time: string
}

export interface MarketTimeAxis {
  sessions: readonly (readonly [start: number, end: number])[]
  minutes: readonly number[]
}

export const mainlandHours = marketMeta.sessions.CN!
export const [morningOpen, morningClose] = mainlandHours[0]!
export const [afternoonOpen, afternoonClose] = mainlandHours[1]!

function sessionHours(key: string) {
  const [[start, end], [resume, close]] = [marketMeta.sessions[key]![0]!, marketMeta.sessions[key]![1]!] as const
  return { start, resume, morningMinutes: end - start, duration: end - start + close - resume, close: beijingTime(close) }
}
export const tradingSessions = { mainland: sessionHours('CN'), hongKong: sessionHours('HK') }

export function barTime(index: number) {
  const morning = tradingSessions.mainland.morningMinutes
  return beijingTime(index <= morning ? morningOpen + index : afternoonOpen + index - morning)
}
export type TradingSession = keyof typeof tradingSessions

export function minuteOfDay(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
}

function outsideMainlandHours(from: number, to: number): [number, number][] {
  const dimmed: [number, number][] = []
  let cursor = from
  for (let day = Math.floor(from / minutesPerDay) * minutesPerDay; day < to; day += minutesPerDay) {
    for (const [open, close] of mainlandHours) {
      const start = day + open
      const end = day + close
      if (end <= cursor || start >= to) continue
      if (cursor < start) dimmed.push([cursor, start])
      cursor = Math.min(end, to)
    }
  }
  if (cursor < to) dimmed.push([cursor, to])
  return dimmed
}

/** 按市场时段把自然分钟投影到交易分钟轴，跨夜报价和非 A 股时段的底色共用同一坐标。 */
export function marketTimeLayout({ sessions, minutes }: MarketTimeAxis) {
  const start = sessions[0]?.[0]
  const end = sessions.at(-1)?.[1]
  if (start === undefined || end === undefined) return undefined

  // Project both prices and background ranges onto the same trading-minute axis.
  const project = (minute: number) => sessions.reduce((total, [open, close]) => total + Math.max(0, Math.min(minute, close) - open), 0)
  const overnight = (minutes.at(-1) ?? Infinity) <= end - minutesPerDay
  return {
    start,
    end,
    duration: project(end),
    positions: minutes.map(minute => project(overnight ? minute + minutesPerDay : minute)),
    dividers: sessions.slice(1).map(([open]) => project(open)),
    dimmed: outsideMainlandHours(start, end)
      .map(([from, to]) => [project(from), project(to)] as const)
      .filter(([from, to]) => from < to),
  }
}

export function tradingMinute(minutes: number, session: TradingSession = 'mainland') {
  const { start, resume, morningMinutes, duration } = tradingSessions[session]
  const morningClose = start + morningMinutes
  const recess = Math.max(0, Math.min(minutes, resume) - morningClose)
  const position = minutes - start - recess
  // Place any closing-auction points at the continuous session boundary.
  return session === 'hongKong' ? Math.min(position, duration) : position
}

/** 按采样顺序生成横坐标。指定市场时扣除午休，省略时按自然整分钟排列，时刻回退视为跨日。 */
export function timePositions(points: readonly TimedPoint[], session?: TradingSession): number[] {
  if (session) return points.map(({ time }) => tradingMinute(minuteOfDay(time), session))

  let previousMinute = -1
  let dayOffset = 0
  return points.map(({ time }) => {
    const minute = minuteOfDay(time)
    if (minute < previousMinute) dayOffset += minutesPerDay
    previousMinute = minute
    return dayOffset + minute
  })
}

/** 在非空坐标中找离目标最近的点，等距时取靠后的下标。 */
export function nearestIndex(values: readonly number[], target: number): number {
  let nearest = 0
  let closest = Infinity
  values.forEach((value, index) => {
    const distance = Math.abs(value - target)
    if (distance <= closest) {
      nearest = index
      closest = distance
    }
  })
  return nearest
}

export function adjacentMinutes(positions: readonly number[], index: number) {
  return positions[index]! - positions[index - 1]! <= 1
}

export function joinsPrevious(values: readonly (number | null)[], index: number, positions?: readonly number[]) {
  if (values[index - 1] == null || values[index] == null) return false
  return !positions || adjacentMinutes(positions, index)
}

/** 生成折线路径和最后一个有效点的标记。传入分钟坐标后，缺失的分钟会断线。 */
export function seriesPath(
  values: readonly (number | null)[],
  x: (index: number) => number,
  y: (value: number) => number,
  positions?: readonly number[],
) {
  let path = ''
  let cx = 0
  let cy = 0
  values.forEach((value, index) => {
    if (value === null) return
    cx = x(index)
    cy = y(value)
    const command = joinsPrevious(values, index, positions) ? 'L' : 'M'
    path += `${command}${cx.toFixed(1)} ${cy.toFixed(1)}`
    // A lone SVG move has no stroke. Keep isolated observations visible.
    if (positions && command === 'M' && !joinsPrevious(values, index + 1, positions)) path += 'h0'
  })
  return { path, marker: path ? { cx, cy } : undefined }
}

interface Extremum {
  value: number
  start: number
  level: number
  text: string
}

const labelRowHeight = 18
export const labelEdgeInset = labelRowHeight / 2
const labelWidthPadding = 10
const estimatedCharWidth = 8
const labelCurveClearance = labelEdgeInset + 3

interface LabelFrame {
  left: number
  right: number
  plotEnd: number
  x: (index: number) => number
  y: (value: number) => number
  positions?: readonly number[]
}

type Curve = { values: readonly (number | null)[]; y?: LabelFrame['y'] }

function crossesLabel(lines: Curve[], frame: LabelFrame, toRight: boolean, inner: number, labelY: number) {
  const { x, positions } = frame
  return lines.some(({ values, y = frame.y }) =>
    values.some((value, index) => {
      if (value === null) return false
      // Count segments crossing the label even when their endpoints lie outside it.
      const from = joinsPrevious(values, index, positions) ? index - 1 : index
      if (toRight ? x(index) < inner : x(from) > inner) return false
      const a = y(values[from]!)
      const b = y(value)
      return Math.min(a, b) <= labelY + labelCurveClearance && Math.max(a, b) >= labelY - labelCurveClearance
    }),
  )
}

function labelOptions(point: Extremum, step: number, lines: Curve[], frame: LabelFrame) {
  const { left, right, plotEnd } = frame
  const width = labelWidthPadding + point.text.replace(/[^\x20-\x7e]/g, '00').length * estimatedCharWidth
  const preferred = point.start < (left + right) / 2
  const options = []
  for (const offset of [0, step, -step, 2 * step, -2 * step]) {
    const labelY = point.level + offset
    if (labelY < labelEdgeInset - 1e-6 || labelY > plotEnd - labelEdgeInset + 1e-6) continue
    for (const toRight of [preferred, !preferred]) {
      const end = toRight ? right : left
      const inner = end + (toRight ? -width : width)
      let collision: boolean | undefined
      const blocked = () => (collision ??= crossesLabel(lines, frame, toRight, inner, labelY))
      options.push({ ...point, end, inner, toRight, labelY, width, blocked })
    }
  }
  return options
}

type LabelOption = ReturnType<typeof labelOptions>[number]

function fitTogether(high: LabelOption, low: LabelOption, width: number) {
  if (low.labelY < high.labelY) return false
  if (low.labelY >= high.labelY + labelRowHeight) return true
  return high.toRight !== low.toRight && high.width + low.width <= width
}

// Prefer clear curves, then straight leaders. Preserve candidate order for ties.
function choosePair(high: LabelOption[], low: LabelOption[], width: number) {
  let best = [high[0]!, low[0]!]
  let fewestOverlaps = Infinity
  let fewestBends = Infinity
  for (const a of high) {
    for (const b of low) {
      if (!fitTogether(a, b, width)) continue
      const bends = Number(a.labelY !== a.level) + Number(b.labelY !== b.level)
      const overlaps = Number(a.blocked()) + Number(b.blocked())
      if (!overlaps && !bends) return [a, b]
      if (overlaps > fewestOverlaps || (overlaps === fewestOverlaps && bends >= fewestBends)) continue
      best = [a, b]
      fewestOverlaps = overlaps
      fewestBends = bends
    }
  }
  return best
}

/** 按最高点、最低点的顺序传入极值，结合图内各条曲线选择标签位置。 */
export function placeExtrema(extrema: Extremum[], lines: Curve[], frame: LabelFrame) {
  const [high, low] = extrema.map((point, index) => labelOptions(point, index === 0 ? -labelRowHeight : labelRowHeight, lines, frame))
  if (!high?.length) return []
  if (!low?.length) return [high.find(option => !option.blocked()) ?? high[0]!]
  return choosePair(high, low, frame.right - frame.left)
}

const defaultDomainPadding = 0.08
const flatSeriesSpanRatio = 0.005
const minFlatSeriesSpan = 0.001

/** 取包含分钟内高低价和最新价的分时范围，空序列返回 undefined。 */
export function intradayPriceRange(
  points: readonly {
    price: number
    low?: number | null
    high?: number | null
  }[],
): [number, number] | undefined {
  if (!points.length) return
  let low = Infinity
  let high = -Infinity
  for (const point of points) {
    low = Math.min(low, point.low ?? point.price, point.price)
    high = Math.max(high, point.high ?? point.price, point.price)
  }
  return [low, high]
}

/** 将参考值纳入纵轴后按跨度比例留白。全程同值时即使指定零留白也会展开范围。 */
export function chartDomain(values: readonly number[], reference?: number, paddingRatio = defaultDomainPadding): [number, number] {
  const extent = reference === undefined ? values : [...values, reference]
  if (extent.length === 0) return [0, 1]
  const min = Math.min(...extent)
  const max = Math.max(...extent)
  // A flat series still needs a nonzero range to place it at the midpoint.
  const padding =
    max === min ? Math.max(Math.abs(min) * flatSeriesSpanRatio, minFlatSeriesSpan) * defaultDomainPadding : (max - min) * paddingRatio
  return [min - padding, max + padding]
}

/** 缩放日线并重算横向滚动距离，使指针下的日期保持不动。滚动距离和指针偏移均以像素计。 */
export function zoomCandles(scale: number, left: number, pointer: number, delta: number, minimum = 1) {
  const next = Math.max(minimum, Math.min(5, scale * Math.exp(-delta / 400)))
  return { scale: next, left: ((left + pointer) * next) / scale - pointer }
}

/** 用完整日线计算均线和 BBI，只返回最近 120 根及对应指标。窗口不足的指标为 null。 */
export function candlesWithIndicators<T extends { close: number }>(history: readonly T[]) {
  const candles = history.slice(-120)
  const offset = history.length - candles.length
  const sums = [0]
  for (const { close } of history) sums.push(sums.at(-1)! + close)
  const average = (end: number, days: number) => (sums[end]! - sums[end - days]!) / days
  const ends = candles.map((_, i) => offset + i + 1)
  const ma = (days: number) => ends.map(end => (end < days ? null : average(end, days)))
  const bbi = ends.map(end => (end < 24 ? null : [3, 6, 12, 24].reduce((sum, days) => sum + average(end, days), 0) / 4))
  return { candles, indicators: { MA5: ma(5), MA10: ma(10), MA20: ma(20), BBI: bbi } }
}
