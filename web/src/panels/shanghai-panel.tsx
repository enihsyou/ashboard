import { SeriesPlot, type Series } from '../charts/SeriesPlot'
import type { FlowValues, PricePoint, Quote } from '../contract'
import { formatAmount, formatDelta, formatPrice, oldestQuoteTimestamp, tone } from '../presentation'
import { shanghai } from '../index-catalog'
import { copy } from '../copy'
import { IndexQuote } from './index-quote'
import { Panel } from './shared'

const priceSeries: Series<PricePoint> = {
  label: '指数',
  color: 'accent',
  value: (point) => point.price,
}

const leadingSeries: Series<PricePoint> = {
  label: '上证领先',
  color: 'amber',
  behind: true,
  value: (point) => point.leading_value ?? null,
}

const momentum = (point: PricePoint) => point.momentum ?? null

export function ShanghaiPanel({ quote, funding, reviewing }: {
  reviewing: boolean
  quote?: Quote
  funding?: FlowValues | null
}) {
  const points = quote?.points ?? []
  const close = quote?.previous_close
  const change = close ? (price: number) => formatDelta(((price - close) / close) * 100, '%') : undefined
  const hasLeading = points.some((point) => point.leading_value != null)
  const hasVolume = points.some((point) => point.volume != null)
  const barLabel = hasVolume ? '成交量' : '成交额'
  const barValue = (point: PricePoint) => hasVolume ? point.volume : point.amount
  const hasBars = points.some((point) => barValue(point) != null)
  const flowFigures = [
    { label: '主力净额', value: funding?.main_net },
    { label: '主买净额', value: funding?.main_buy_net },
  ]

  return (
    <Panel
      title={shanghai.name}
      delayAsOf={oldestQuoteTimestamp(quote)}
      className="panel-shanghai"
      headerEnd={<>
        <IndexQuote quote={quote} />
        {flowFigures.some(({ value }) => value != null) && (
          <div className="shanghai-funding">
            {flowFigures.map(({ label, value }) => (
              <span key={label}>
                {label}
                <strong className={tone(value)}>{formatAmount(value, true)}</strong>
              </span>
            ))}
          </div>
        )}
      </>}
    >
      {reviewing && !points.length
        ? <div className="empty-state">{copy.status.historyUnavailable}</div>
        : <SeriesPlot
            label={shanghai.name + '分时'}
            points={points}
            chartState={quote?.chart_state ?? 'loading'}
            session="mainland"
            series={hasLeading ? [priceSeries, leadingSeries] : [priceSeries]}
            reference={close ?? undefined}
            format={formatPrice}
            formatChange={change}
            baselineBars={momentum}
            bottomBars={hasBars ? {
              label: barLabel,
              value: barValue,
              color: (point, index) => {
                const previous = points[index - 1]?.price ?? close ?? point.price
                return point.price === previous ? 'muted' : point.price > previous ? 'up' : 'down'
              },
            } : undefined}
            detail={(point) => {
              const traded = barValue(point)
              return [
                ...(change ? [{ name: '涨跌幅', value: change(point.price) }] : []),
                ...(point.momentum != null ? [{ name: '分时动量', value: formatDelta(point.momentum) }] : []),
                ...(traded != null ? [{ name: barLabel, value: formatAmount(traded) + (hasVolume ? '手' : '元') }] : []),
              ]
            }}
          />}
    </Panel>
  )
}
