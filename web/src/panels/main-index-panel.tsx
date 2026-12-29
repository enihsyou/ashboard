import { copy } from '../copy'
import { DashboardCapabilities } from '../dashboard-view'
import { memo, use } from 'react'
import { SeriesPlot, type Series } from '../charts/SeriesPlot'
import type { PlottedQuote as Quote } from '../market/market-sync'
import type { IndexFunding, PricePoint } from '../contract'
import { formatAmount, formatYuan } from '../market/amount'
import { formatDelta, formatPrice, oldestQuoteTimestamp, tone } from '../presentation'
import { IndexQuote } from './index-quote'
import { Panel } from './shared'

const priceSeries: Series<PricePoint> = {
  label: '指数',
  showExtrema: true,
  color: 'accent',
  value: point => point.price,
}

const momentum = (point: PricePoint) => point.momentum

export function MainIndexPanel({
  name,
  leadingLabel,
  quote,
  funding,
}: {
  name: string
  leadingLabel: string
  quote?: Quote
  funding?: IndexFunding | null
}) {
  const flowFigures = [
    { label: '主力净额', value: funding?.main_net },
    { label: '主买净额', value: funding?.main_buy_net },
  ]

  return (
    <Panel
      title={name}
      delayAsOf={oldestQuoteTimestamp(quote)}
      className='panel-main-index'
      headerEnd={
        <>
          <IndexQuote quote={quote} />
          {flowFigures.some(({ value }) => value != null) && (
            <div className='shanghai-funding'>
              {flowFigures.map(({ label, value }) => (
                <span key={label}>
                  {label}
                  <strong className={tone(value)}>{formatAmount(value, true)}</strong>
                </span>
              ))}
            </div>
          )}
        </>
      }
    >
      <IndexChart
        name={name}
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
  points = [],
  close,
  chartState,
}: {
  name: string
  leadingLabel: string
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
  const hasBars = points.some(point => point.amount != null)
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
      bottomBars={
        hasBars
          ? {
              label: copy.turnover,
              value: point => point.amount,
              color: (point, index) => {
                const previous = points[index - 1]?.price ?? close ?? point.price
                return point.price === previous ? 'muted' : point.price > previous ? 'up' : 'down'
              },
            }
          : undefined
      }
      detail={point => {
        const traded = point.amount
        return [
          ...(change ? [{ name: copy.changePct, value: change(point.price) }] : []),
          ...(point.momentum != null ? [{ name: '分时动量', value: formatDelta(point.momentum) }] : []),
          ...(traded != null ? [{ name: copy.turnover, value: formatYuan(traded) }] : []),
        ]
      }}
    />
  )
})
