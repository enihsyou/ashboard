import { flowLabels, panels } from '../copy.ts'
import type { FlowPoint } from '../contract'
import { formatTurnoverChange, turnoverChangePercent, type TurnoverComparison } from '../market/turnover.ts'
import { formatChartAmount } from '../market/amount.ts'
import { barTime } from '../market/trading-time.ts'
import { timePositions } from './geometry.ts'
import type { Series } from './series-layout'

const turnoverSeries: Series<TurnoverComparison>[] = [
  { label: '当日', color: 'accent', value: point => point.today },
  { label: '上一交易日', color: 'muted', lineStyle: 'dashed', behind: true, value: point => point.previous },
]

const changeSeries: Series<TurnoverComparison>[] = [
  { label: '较上日同刻增减幅', color: 'accent', showExtrema: true, value: turnoverChangePercent },
]

export function turnoverChangeAmount({ today, previous }: TurnoverComparison) {
  return today === null || previous === null ? null : today - previous
}

function minuteDetail(point: TurnoverComparison) {
  if (point.today === null) return []
  return [
    { name: '较上日同刻差额', value: formatChartAmount(turnoverChangeAmount(point), true) },
    { name: '单分钟', value: formatChartAmount(point.minute), gap: true },
    { name: '较前一分钟', value: formatChartAmount(point.minute_change, true) },
  ]
}

function changeDetail(point: TurnoverComparison) {
  const totals = turnoverSeries.map(({ label, value }) => ({ name: label, value: formatChartAmount(value(point)) }))
  return [...totals, ...minuteDetail(point)]
}

export type TurnoverProjection = (point: TurnoverComparison) => number | null

export function turnoverView(points: readonly TurnoverComparison[], showAmounts: boolean, projection?: TurnoverProjection) {
  // 集合竞价可能已经写入 09:31 首点，等首分钟结束再算增幅，期间保持所选视图。
  const index = points.findLastIndex(point => point.today != null)
  const latest = points[index]
  const comparable =
    latest && latest.time <= barTime(1)
      ? points.some(point => point.previous != null && point.previous > 0)
      : points.some(point => turnoverChangePercent(point) !== null)
  const change = latest && turnoverChangePercent(latest)
  const description = change == null ? panels.turnover : `${panels.turnover}较上日同刻 ${formatTurnoverChange(change)}`
  const initialIndex = Math.max(0, index)
  if (comparable && !showAmounts)
    return {
      comparable,
      label: `${description}，增减幅视图，双击或按空格切换至金额`,
      series: changeSeries,
      detail: changeDetail,
      format: formatTurnoverChange,
      initialIndex,
    }
  const series: Series<TurnoverComparison>[] = projection
    ? [...turnoverSeries, { label: '预计', color: 'accent', lineStyle: 'forecast', behind: true, value: projection }]
    : turnoverSeries
  return {
    comparable,
    label: comparable ? `${description}，金额视图，双击或按空格切换至增减幅` : panels.turnover,
    initialIndex,
    series,
    tipSeries: turnoverSeries,
    detail: minuteDetail,
    format: formatChartAmount,
  }
}

type FundingPoint = FlowPoint & {
  minuteChange: number | null
  hs300Change: number | null
  restChange: number | null
}

export function remainingNet(point: FlowPoint) {
  return point.hs300_net == null ? null : point.market.main_net - point.hs300_net
}

export const fundingSeries: Series<FundingPoint>[] = [
  { label: panels.funding, color: 'accent', showExtrema: true, value: point => point.market.main_net },
  { label: flowLabels.hs300, color: 'amber', behind: true, value: point => point.hs300_net ?? null },
  { label: '超大单净流入', color: 'up', value: point => point.market.super_large_net },
  { label: '大单净流入', color: 'muted', value: point => point.market.large_net },
  { label: '中单净流入', color: 'violet', value: point => point.market.medium_net },
  { label: '小单净流入', color: 'down', value: point => point.market.small_net },
]

export function visibleFundingSeries(showOrders: boolean): Series<FundingPoint>[] {
  return showOrders ? fundingSeries.slice(2) : fundingSeries.slice(0, 2)
}

/** 从累计资金计算分钟净额变化。只对相邻交易分钟求差，首点和缺口后的首点留空。 */
export function fundingPoints(points: readonly FlowPoint[]): FundingPoint[] {
  const positions = timePositions(points, 'CN')
  return points.map((point, i) => {
    const previous = points[i - 1]
    const consecutive = previous && positions[i]! - positions[i - 1]! === 1
    const minuteChange = consecutive ? point.market.main_net - previous.market.main_net : null
    const hs300Change = consecutive && point.hs300_net != null && previous.hs300_net != null ? point.hs300_net - previous.hs300_net : null
    const restChange = minuteChange != null && hs300Change != null ? minuteChange - hs300Change : null
    return { ...point, minuteChange, hs300Change, restChange }
  })
}
