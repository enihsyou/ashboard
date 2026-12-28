import { memo } from 'react'
import type { PlottedQuote as Quote } from '../market/market-sync'
import type { LoadState, PricePoint } from '../contract'
import { decimalNumber, intradayPriceRange, type MarketTimeAxis, type TradingSession } from "./geometry";
import { SeriesPlot } from "./SeriesPlot";

interface SparklineProps {
  points: readonly PricePoint[];
  chartState?: LoadState;
  previousClose?: number | null;
  label: string;
  preset: "spark" | "compact";
  session?: TradingSession;
  timeAxis?: MarketTimeAxis;
}

export function QuoteSparkline({ quote, ...props }: Pick<SparklineProps, "label" | "preset" | "session" | "timeAxis"> & {
  quote?: Quote;
}) {
  return <Sparkline {...props} points={quote?.points ?? []}
    chartState={quote?.chart_state ?? "loading"} previousClose={quote?.previous_close} />;
}

export const Sparkline = memo(function Sparkline({
  points,
  chartState,
  previousClose,
  label,
  preset,
  session,
  timeAxis,
}: SparklineProps) {
  const last = points.at(-1)?.price;
  const baseline = previousClose ?? points[0]?.price;
  const delta = last === undefined || baseline === undefined ? 0 : last - baseline;
  const color = delta === 0 ? "muted" : delta > 0 ? "up" : "down";
  return (
    <SeriesPlot
      tabIndex={-1}
      label={label}
      points={points}
      chartState={chartState}
      reference={previousClose ?? undefined}
      priceRange={intradayPriceRange(points)}
      session={session}
      timeAxis={timeAxis}
      preset={preset}
      format={(price) => decimalNumber.format(price)}
      series={[{ label: "价格", color, value: (point) => point.price }]}
    />
  );
})
