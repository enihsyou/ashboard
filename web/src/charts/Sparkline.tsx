import { memo } from 'react'
import type { PlottedQuote as Quote } from '../market/market-sync'
import type { LoadState, PricePoint } from '../contract'
import { decimalNumber } from '../presentation'
import { intradayPriceRange, type MarketTimeAxis } from './geometry'
import { type TradingSession } from '../market/trading-time'
import { SeriesPlot } from './SeriesPlot'

interface SparklineProps {
  points: readonly PricePoint[]
  chartState?: LoadState
  previousClose?: number | null
  label: string
  preset: 'spark' | 'compact'
  session?: TradingSession
  timeAxis?: MarketTimeAxis
}

/** 从指数报价提取分时、昨收和加载状态。已有独立分时点时直接用 Sparkline。 */
export function QuoteSparkline({
  quote,
  ...props
}: Pick<SparklineProps, 'label' | 'preset' | 'session' | 'timeAxis'> & {
  quote?: Quote
}) {
  return (
    <Sparkline {...props} points={quote?.points ?? []} chartState={quote?.chart_state ?? 'loading'} previousClose={quote?.previous_close} />
  )
}

function lineColor(points: readonly PricePoint[], previousClose?: number | null) {
  const last = points.at(-1)?.price
  const baseline = previousClose ?? points[0]?.price
  if (last === undefined || baseline === undefined || last === baseline) return 'muted'
  return last > baseline ? 'up' : 'down'
}

export const Sparkline = memo(function Sparkline({ points, previousClose, ...props }: SparklineProps) {
  const color = lineColor(points, previousClose)
  return (
    <SeriesPlot
      {...props}
      tabIndex={-1}
      points={points}
      reference={previousClose ?? undefined}
      priceRange={intradayPriceRange(points)}
      format={decimalNumber.format}
      series={[{ label: '价格', color, value: point => point.price }]}
    />
  )
})
