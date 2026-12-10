import type { Anomaly, PricePoint } from "../contract";
import { decimalNumber } from "./geometry";
import { SeriesPlot } from "./SeriesPlot";

interface SparklineProps {
  points: readonly PricePoint[];
  previousClose?: number | null;
  label: string;
  annotations?: readonly Anomaly[];
  compact?: boolean;
  mainland?: boolean;
}

export function Sparkline({ points, previousClose, label, annotations, compact, mainland }: SparklineProps) {
  const last = points.at(-1)?.price;
  const baseline = previousClose ?? points[0]?.price;
  const delta = last === undefined || baseline === undefined ? 0 : last - baseline;
  const color = delta === 0 ? "muted" : delta > 0 ? "up" : "down";
  return (
    <SeriesPlot
      label={label}
      points={points}
      reference={previousClose ?? undefined}
      mainland={mainland}
      annotations={annotations}
      compact={compact}
      spark
      format={(price) => decimalNumber.format(price)}
      series={[{ label: "价格", color, value: (point) => point.price }]}
    />
  );
}
