import { copy } from '../copy'
import { DashboardCapabilities } from '../dashboard-view'
import { memo, use, useMemo, useState } from 'react'
import type { SeriesColor } from '../charts/series-layout'
import { SeriesPlot, type Series } from '../charts/SeriesPlot'
import type { PlottedQuote as Quote } from '../market/market-sync'
import { indexActivity, orderDetails, type IndexActivity } from '../charts/index-orders'
import type { FlowPoint, IndexFunding, PricePoint } from '../contract'
import { formatAmount, formatYuan } from '../market/amount'
import { formatDelta, formatPercent, formatPrice, oldestQuoteTimestamp, tone } from '../presentation'
import { IndexQuote } from './index-quote'
import { Panel } from './shared'

const priceSeries: Series<PricePoint> = {
  label: '指数',
  showExtrema: true,
  color: 'accent',
  value: point => point.price,
}

const momentum = (point: PricePoint) => point.momentum

function barColor(value: number): SeriesColor {
  if (!value) return 'muted'
  return value > 0 ? 'up' : 'down'
}

export function MainIndexPanel({
  name,
  leadingLabel,
  quote,
  funding,
  flows,
}: {
  name: string
  leadingLabel: string
  quote?: Quote
  funding?: IndexFunding | null
  flows?: FlowPoint[]
}) {
  const [showOrders, setShowOrders] = useState(false)
  const symbol = quote?.symbol
  const activity = useMemo(() => indexActivity(flows ?? [], symbol ?? ''), [flows, symbol])
  const { latest } = activity
  const flowFigures = [
    { label: '主力净额', value: funding?.main_net },
    { label: '主买净额', value: funding?.main_buy_net },
  ]
  const comparable = quote?.points?.some(point => activity.minutes.has(point.time)) ?? false
  const delayed = latest && flows?.at(-1)?.time !== latest.time

  return (
    <Panel
      title={name}
      delayAsOf={oldestQuoteTimestamp(quote)}
      className='panel-main-index'
      headerEnd={
        <>
          <IndexQuote quote={quote} />
          {(latest || flowFigures.some(({ value }) => value != null)) && (
            <div className='shanghai-funding'>
              {latest && (
                <span
                  title={`东方财富 · 截至 ${latest.time} 大单与超大单累计参与占比，流入 ${formatYuan(latest.inflow)}，流出 ${formatYuan(latest.outflow)}。${comparable ? '' : '暂无连续采样，无法计算分钟大单柱。'}`}
                >
                  {delayed && latest.time + ' · '}大单占比<strong>{formatPercent(latest.share)}</strong>
                </span>
              )}
              {comparable && (
                <button
                  type='button'
                  className='flow-switch'
                  aria-pressed={showOrders}
                  title='切换成交额柱和大单柱'
                  onClick={() => setShowOrders(value => !value)}
                >
                  大单柱
                </button>
              )}
              {flowFigures.map(
                ({ label, value }) =>
                  value != null && (
                    <span key={label} title='通达信'>
                      {label}
                      <strong className={tone(value)}>{formatAmount(value, true)}</strong>
                    </span>
                  ),
              )}
            </div>
          )}
        </>
      }
    >
      <IndexChart
        name={name}
        activity={activity}
        showOrders={showOrders && comparable}
        leadingLabel={leadingLabel}
        points={quote?.points}
        close={quote?.previous_close}
        chartState={quote?.chart_state}
      />
    </Panel>
  )
}

// Quote ticks update the header independently of the minute series.
const IndexChart = memo(function IndexChart({
  name,
  leadingLabel,
  activity,
  showOrders,
  points = [],
  close,
  chartState,
}: {
  name: string
  leadingLabel: string
  activity: IndexActivity
  showOrders: boolean
  points?: PricePoint[]
  close?: Quote['previous_close']
  chartState?: Quote['chart_state']
}) {
  const leadingSeries: Series<PricePoint> = {
    label: leadingLabel,
    color: 'amber',
    behind: true,
    value: point => point.leading_value,
  }
  const change = close ? (price: number) => formatDelta(((price - close) / close) * 100, '%') : undefined
  const hasLeading = points.some(point => point.leading_value != null)
  const bars = showOrders
    ? {
        label: '大单',
        value: (point: PricePoint) => activity.minutes.get(point.time)?.rate ?? null,
        color: (point: PricePoint) => barColor(activity.minutes.get(point.time)?.net ?? 0),
      }
    : {
        label: copy.turnover,
        value: (point: PricePoint) => point.amount,
        color: (point: PricePoint, index: number) => {
          const previous = points[index - 1]?.price ?? close ?? point.price
          return barColor(point.price - previous)
        },
      }
  return use(DashboardCapabilities).historicalEmptyState && !points.length ? (
    <div className='empty-state'>{copy.historyUnavailable}</div>
  ) : (
    <SeriesPlot
      preset='full'
      label={name + '分时'}
      points={points}
      chartState={chartState ?? 'loading'}
      session='mainland'
      series={hasLeading ? [priceSeries, leadingSeries] : [priceSeries]}
      reference={close ?? undefined}
      format={formatPrice}
      formatChange={change}
      baselineBars={momentum}
      bands={activity.bands}
      bottomBars={bars}
      detail={point => {
        const traded = point.amount
        return [
          ...(change ? [{ name: copy.changePct, value: change(point.price) }] : []),
          ...(point.momentum != null ? [{ name: '分时动量', value: formatDelta(point.momentum) }] : []),
          ...orderDetails(activity, point.time),
          ...(traded != null ? [{ name: copy.turnover, value: formatYuan(traded) }] : []),
        ]
      }}
    />
  )
})
