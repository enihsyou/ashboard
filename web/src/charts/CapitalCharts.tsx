import { copy, flowLabels, panels } from '../copy'
import { formatChartAmount, formatNetFlow } from '../market/amount'
import { formatEtfPrice } from './chart-labels'
import { seriesUrl } from '../market/intraday'
import { useJson } from '../use-json'
import { useMemo, useState } from 'react'
import { etfTime, formatEtfLots, ratioLabel, type EtfHit, type EtfOverlay } from '../etf/etf'
import type { TurnoverComparison } from '../market/turnover'
import type { EtfSeries, FlowPoint } from '../contract'
import { indexActivity, orderSummary } from './index-orders'
import {
  fundingPoints,
  remainingNet,
  turnoverChangeAmount,
  turnoverView,
  visibleFundingSeries,
  type TurnoverProjection,
} from './capital-series'
import type { TipRow } from './ChartTip'
import { SeriesPlot } from './SeriesPlot'

function tipGroups(...groups: readonly (readonly TipRow[])[]): TipRow[] {
  const rows: TipRow[] = []
  for (const group of groups) {
    if (!group.length) continue
    const [first, ...rest] = group
    rows.push(rows.length ? { ...first!, gap: true } : first!, ...rest)
  }
  return rows
}

function EtfDetail({ hits }: { hits: EtfHit[] }) {
  const [symbol, select] = useState('')
  const selected = hits.find(hit => hit.target.symbol === symbol) ?? hits[0]!
  const { episode, point } = selected
  return (
    <div className='etf-detail'>
      <strong>ETF 放量 · {hits.length} 只</strong>
      <div className='etf-list'>
        {hits.map(hit => (
          <button
            key={hit.target.symbol}
            type='button'
            tabIndex={-1}
            aria-pressed={hit === selected}
            onClick={() => select(hit.target.symbol)}
          >
            <span>{hit.target.name}</span>
            <span className='decimal'>
              {hit.point.minutes} 分钟 {formatChartAmount(hit.point.amount)} · {ratioLabel(hit.point)}
            </span>
          </button>
        ))}
      </div>
      <div>
        {selected.target.symbol.slice(2)}&emsp;{episode.start.time}–{episode.end.time}&emsp;单分钟最低 {formatChartAmount(point.minimum)}
      </div>
      <EtfMinutes key={selected.date + selected.target.symbol + selected.latest} selected={selected} />
    </div>
  )
}

function EtfMinutes({ selected }: { selected: EtfHit }) {
  const { date, target, point, review, until, latest } = selected
  const { data: rows } = useJson<Record<string, EtfSeries>>(seriesUrl(date, [target.symbol], [], review))
  if (rows === undefined) return <div>{copy.loadingIntraday}</div>
  const unavailable = <div>分时暂不可用</div>
  const data = rows?.[target.symbol]
  if (data?.kind !== 'etf') return unavailable
  const minutes = data.points
    .map(bar => ({ ...bar, time: etfTime(bar.index) }))
    .filter(bar => bar.index <= latest && (!until || bar.time <= until))
  const bar = minutes.find(bar => bar.index === point.index)
  if (!bar) return unavailable
  return (
    <>
      <div className='decimal'>
        {point.time}&emsp;{formatEtfPrice(bar.price)} 元&emsp;{formatEtfLots(bar.volume_lots)}
      </div>
      <div inert>
        <SeriesPlot
          preset='spark'
          label={selected.target.name + '分时'}
          points={minutes}
          session='CN'
          format={formatEtfPrice}
          bands={[{ start: point.index + 0.5, end: point.index + 1.5, count: 5 }]}
          series={[{ label: '价格', color: 'accent', value: item => item.price }]}
          bottomBars={{
            label: copy.turnover,
            value: item => item.amount,
            color: (item, i) => (item.price >= (minutes[i - 1]?.price ?? item.price) ? 'up' : 'down'),
          }}
        />
      </div>
    </>
  )
}

export function TurnoverChart({
  points,
  etfs,
  projection,
}: {
  points: readonly TurnoverComparison[]
  etfs?: EtfOverlay
  projection?: TurnoverProjection
}) {
  const [showAmounts, setShowAmounts] = useState(false)
  const { comparable, ...view } = turnoverView(points, showAmounts, projection)
  return (
    <SeriesPlot
      {...view}
      preset='full'
      session='CN'
      reference={0}
      points={points}
      baselineBars={turnoverChangeAmount}
      onToggle={comparable ? () => setShowAmounts(current => !current) : undefined}
      bands={etfs?.bands}
      tipContent={point => {
        const hits = etfs?.hits.get(point.time)
        return hits && <EtfDetail hits={hits} />
      }}
    />
  )
}

export function FundingChart({
  points,
  showOrders,
  onToggle,
}: {
  points: readonly FlowPoint[]
  showOrders: boolean
  onToggle: () => void
}) {
  const series = useMemo(() => fundingPoints(points), [points])
  const activity = useMemo(() => indexActivity(points, 'sh000300'), [points])
  return (
    <SeriesPlot
      preset='full'
      label={
        showOrders
          ? `各档订单净流入分时，双击或按空格切换至${panels.funding}与沪深 300`
          : `${panels.funding}与沪深 300 分时，双击或按空格切换至各档订单净流入`
      }
      onToggle={onToggle}
      points={series}
      session='CN'
      reference={0}
      format={formatNetFlow}
      series={visibleFundingSeries(showOrders)}
      baselineBars={point => point.minuteChange}
      detail={
        showOrders
          ? point => [
              { name: panels.funding, value: formatNetFlow(point.market.main_net), gap: true },
              { name: '主力分钟净额', value: formatNetFlow(point.minuteChange) },
            ]
          : undefined
      }
      tipRows={
        showOrders
          ? undefined
          : point =>
              tipGroups(
                [
                  { name: panels.funding, color: 'accent', value: formatNetFlow(point.market.main_net) },
                  { name: '主力分钟净额', value: formatNetFlow(point.minuteChange) },
                ],
                [
                  { name: flowLabels.hs300, color: 'amber', value: point.hs300_net == null ? '—' : formatNetFlow(point.hs300_net) },
                  { name: '沪深 300 分钟净额', value: formatNetFlow(point.hs300Change) },
                  ...orderSummary(activity, point.time, '沪深 300 '),
                ],
                [
                  { name: flowLabels.rest, value: formatNetFlow(remainingNet(point)) },
                  { name: '其余分钟净额', value: formatNetFlow(point.restChange) },
                ],
              )
      }
    />
  )
}
