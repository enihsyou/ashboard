import type { Anomaly, PricePoint } from "../contract";
import { decimalNumber, formatAmount } from "./geometry";
import { SeriesPlot } from "./SeriesPlot";

interface SparklineProps {
  points: readonly PricePoint[];
  previousClose?: number | null;
  label: string;
  annotations?: readonly Anomaly[];
  compact?: boolean;
  mainland?: boolean;
  showVolume?: boolean;
  currency?: string | null;
}

export function Sparkline({
  points,
  previousClose,
  label,
  annotations,
  compact,
  mainland,
  showVolume = false,
  currency,
}: SparklineProps) {
  const last = points.at(-1)?.price;
  const baseline = previousClose ?? points[0]?.price;
  const delta = last === undefined || baseline === undefined ? 0 : last - baseline;
  const color = delta === 0 ? "muted" : delta > 0 ? "up" : "down";
  const metric = !showVolume ? undefined : points.some((point) => point.volume != null)
    ? "volume" : points.some((point) => point.amount != null) ? "amount" : undefined;
  const barLabel = metric === "volume" ? "成交量" : "成交额";
  const amountUnit = currency === "HKD" ? "港元" : currency === "CNY" ? "元" : "";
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
      bars={metric ? { series: [{ label: barLabel, color: "accent", value: (point) => point[metric] }] } : undefined}
      detail={metric ? (point) => {
        const value = point[metric];
        return value == null ? [] : [{
          name: barLabel,
          value: metric === "volume" ? decimalNumber.format(value) : `${formatAmount(value)}${amountUnit}`,
        }];
      } : undefined}
    />
  );
}
