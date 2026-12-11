import { SeriesPlot, type Series } from '../charts/SeriesPlot'
import type { PricePoint, Quote } from '../contract'
import { formatAmount, formatDelta, formatPrice } from '../presentation'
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
  value: (point) => point.leading_value ?? null,
}

const momentum = (point: PricePoint) => point.momentum ?? null

export function ShanghaiPanel({ quote }: { quote?: Quote }) {
  const points = quote?.points ?? []
  const close = quote?.previous_close
  const change = close ? (price: number) => formatDelta(((price - close) / close) * 100, '%') : undefined
  const hasLeading = points.some((point) => point.leading_value != null)
  const hasVolume = points.some((point) => point.volume != null)
  const barLabel = hasVolume ? '成交量' : '成交额'
  const barValue = (point: PricePoint) => hasVolume ? point.volume : point.amount
  const hasBars = points.some((point) => barValue(point) != null)

  return (
    <Panel title="上证指数" className="panel-shanghai">
      <IndexQuote quote={quote} />
      <SeriesPlot
        label="上证指数分时"
        points={points}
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
      />
    </Panel>
  )
}
