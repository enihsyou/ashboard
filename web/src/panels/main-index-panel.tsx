import { SeriesPlot, type Series } from '../charts/SeriesPlot'
import type { IndexFunding, PricePoint, Quote } from '../contract'
import { formatAmount, formatDelta, formatPrice, oldestQuoteTimestamp, tone } from '../presentation'
import { copy } from '../copy'
import { IndexQuote } from './index-quote'
import { Panel } from './shared'

const priceSeries: Series<PricePoint> = {
  label: '指数',
  showExtrema: true,
  color: 'accent',
  value: (point) => point.price,
}

const momentum = (point: PricePoint) => point.momentum

export function MainIndexPanel({ name, leadingLabel, quote, funding, reviewing }: {
  name: string
  leadingLabel: string
  reviewing: boolean
  quote?: Quote
  funding?: IndexFunding | null
}) {
  const leadingSeries: Series<PricePoint> = {
    label: leadingLabel,
    color: 'amber',
    behind: true,
    value: (point) => point.leading_value,
  }
  const points = quote?.points ?? []
  const close = quote?.previous_close
  const change = close ? (price: number) => formatDelta(((price - close) / close) * 100, '%') : undefined
  const hasLeading = points.some((point) => point.leading_value != null)
  const hasBars = points.some((point) => point.amount != null)
  const flowFigures = [
    { label: '主力净额', value: funding?.main_net },
    { label: '主买净额', value: funding?.main_buy_net },
  ]

  return (
    <Panel
      title={name}
      delayAsOf={oldestQuoteTimestamp(quote)}
      className="panel-main-index"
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
            label={name + '分时'}
            points={points}
            chartState={quote?.chart_state ?? 'loading'}
            session="mainland"
            series={hasLeading ? [priceSeries, leadingSeries] : [priceSeries]}
            reference={close ?? undefined}
            format={formatPrice}
            formatChange={change}
            baselineBars={momentum}
            bottomBars={hasBars ? {
              label: '成交额',
              value: (point) => point.amount,
              color: (point, index) => {
                const previous = points[index - 1]?.price ?? close ?? point.price
                return point.price === previous ? 'muted' : point.price > previous ? 'up' : 'down'
              },
            } : undefined}
            detail={(point) => {
              const traded = point.amount
              return [
                ...(change ? [{ name: '涨跌幅', value: change(point.price) }] : []),
                ...(point.momentum != null ? [{ name: '分时动量', value: formatDelta(point.momentum) }] : []),
                ...(traded != null ? [{ name: '成交额', value: formatAmount(traded) + '元' }] : []),
              ]
            }}
          />}
    </Panel>
  )
}
