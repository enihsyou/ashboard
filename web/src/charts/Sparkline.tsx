import type { PricePoint } from "../contract";
import { decimalNumber, type TradingSession } from "./geometry";
import { SeriesPlot } from "./SeriesPlot";

interface SparklineProps {
  points: readonly PricePoint[];
  previousClose?: number | null;
  label: string;
  compact?: boolean;
  session?: TradingSession;
}

export function Sparkline({
  points,
  previousClose,
  label,
  compact,
  session,
}: SparklineProps) {
  const last = points.at(-1)?.price;
  const baseline = previousClose ?? points[0]?.price;
  const delta = last === undefined || baseline === undefined ? 0 : last - baseline;
  const color = delta === 0 ? "muted" : delta > 0 ? "up" : "down";
  return (
    <SeriesPlot
      label={label}
      points={points}
      reference={previousClose ?? undefined}
      session={session}
      compact={compact}
      spark
      format={(price) => decimalNumber.format(price)}
      series={[{ label: "价格", color, value: (point) => point.price }]}
    />
  );
}
