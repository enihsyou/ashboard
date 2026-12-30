import { copy } from '../copy'
import { DashboardCapabilities } from '../dashboard-view'
import { memo, use, useMemo } from 'react'
import type { SeriesColor } from '../charts/series-layout'
import { SeriesPlot, type Series } from '../charts/SeriesPlot'
import type { PlottedQuote as Quote } from '../market/market-sync'
import { indexActivity, orderBubbles, orderDetails, type IndexActivity } from '../charts/index-orders'
import type { FlowPoint, IndexFunding, PricePoint } from '../contract'
import { formatAmount, formatYuan } from '../market/amount'
import { formatDelta, formatPercent, formatPrice, oldestQuoteTimestamp, tone } from '../presentation'
import { IndexQuote } from './index-quote'
import { MarketLabel } from './market-label'
import { Panel } from './shared'

const priceSeries: Series<PricePoint> = {
  label: '指数',
  showExtrema: true,
  color: 'accent',
  value: point => point.price,
}

const momentum = (point: PricePoint) => point.momentum

function directionColor(value: number): SeriesColor {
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
  const symbol = quote?.symbol
  const activity = useMemo(() => indexActivity(flows ?? [], symbol ?? ''), [flows, symbol])
  const { latest } = activity
  const flowFigures = [
    { label: '主力净额', value: funding?.main_net },
    { label: '主买净额', value: funding?.main_buy_net },
  ]
  const delayed = latest && flows?.at(-1)?.time !== latest.time

  return (
    <Panel
      title={<MarketLabel name={name} asOf={oldestQuoteTimestamp(quote)} />}
      className='panel-main-index'
      headerEnd={
        <>
          <IndexQuote quote={quote} />
          {(latest || flowFigures.some(({ value }) => value != null)) && (
            <div className='shanghai-funding'>
              {latest && (
                <span
                  title={`东方财富 · 截至 ${latest.time} 大单与超大单累计参与占比，流入 ${formatYuan(latest.inflow)}，流出 ${formatYuan(latest.outflow)}。`}
                >
                  {delayed && latest.time + ' · '}大单占比<strong>{formatPercent(latest.share)}</strong>
                </span>
              )}
              {flowFigures.map(
                ({ label, value }) =>
                  value != null && (
                    <span key={label} title='通达信'>
                      {label}
                      <strong className={tone(value)}>{formatAmount(value, 'signed')}</strong>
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
  points = [],
  close,
  chartState,
}: {
  name: string
  leadingLabel: string
  activity: IndexActivity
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
  return use(DashboardCapabilities).historicalEmptyState && !points.length ? (
    <div className='empty-state'>{copy.historyUnavailable}</div>
  ) : (
    <SeriesPlot
      preset='full'
      label={name + '分时'}
      points={points}
      chartState={chartState ?? 'loading'}
      session='CN'
      series={hasLeading ? [priceSeries, leadingSeries] : [priceSeries]}
      reference={close ?? undefined}
      format={formatPrice}
      formatChange={change}
      baselineBars={momentum}
      bottomBars={{
        label: copy.turnover,
        value: point => point.amount,
        color: (point, index) => {
          const previous = points[index - 1]?.price ?? close ?? point.price
          return directionColor(point.price - previous)
        },
      }}
      underlay={frame =>
        orderBubbles(activity, points, frame).map(({ time, strength, ...circle }) => (
          <circle key={time} {...circle} className={`charts-order-bubble charts-${directionColor(strength)}`} />
        ))
      }
      detail={point => {
        const traded = point.amount
        const market = [
          ...(change ? [{ name: copy.changePct, value: change(point.price) }] : []),
          ...(point.momentum != null ? [{ name: '分时动量', value: formatDelta(point.momentum) }] : []),
          ...(traded != null ? [{ name: copy.turnover, value: formatYuan(traded) }] : []),
        ]
        const orders = orderDetails(activity, point.time)
        return orders.length ? [...market, { ...orders[0]!, gap: true }, ...orders.slice(1)] : market
      }}
    />
  )
})
