import type { LoadState, PricePoint } from "../contract";
import { decimalNumber, type MarketTimeAxis, type TradingSession } from "./geometry";
import { SeriesPlot } from "./SeriesPlot";

interface SparklineProps {
  points: readonly PricePoint[];
  chartState?: LoadState;
  previousClose?: number | null;
  label: string;
  compact?: boolean;
  session?: TradingSession;
  timeAxis?: MarketTimeAxis;
}

export function Sparkline({
  points,
  chartState,
  previousClose,
  label,
  compact,
  session,
  timeAxis,
}: SparklineProps) {
  const last = points.at(-1)?.price;
  const baseline = previousClose ?? points[0]?.price;
  const delta = last === undefined || baseline === undefined ? 0 : last - baseline;
  const color = delta === 0 ? "muted" : delta > 0 ? "up" : "down";
  return (
    <SeriesPlot
      label={label}
      points={points}
      chartState={chartState}
      reference={previousClose ?? undefined}
      session={session}
      timeAxis={timeAxis}
      compact={compact}
      spark
      format={(price) => decimalNumber.format(price)}
      series={[{ label: "价格", color, value: (point) => point.price }]}
    />
  );
}
