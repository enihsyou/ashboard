import type { FlowPoint, TurnoverPoint } from "../contract";
import { formatAmount } from "./geometry";
import { SeriesPlot, type Series } from "./SeriesPlot";

const turnoverSeries: readonly Series<TurnoverPoint>[] = [
  { label: "今日", color: "accent", value: (point) => point.today },
  { label: "上一交易日", color: "muted", dashed: true, value: (point) => point.previous },
];

export function TurnoverChart({ points }: { points: readonly TurnoverPoint[] }) {
  return (
    <SeriesPlot
      label="累计成交额"
      points={points}
      session="mainland"
      reference={0}
      format={formatAmount}
      series={turnoverSeries}
      detail={(point) => point.today === null ? [] : [
        { name: "单分钟", value: point.minute === null ? "—" : formatAmount(point.minute) },
        { name: "较前一分钟", value: point.minute_change === null ? "—"
          : `${point.minute_change > 0 ? "+" : ""}${formatAmount(point.minute_change)}` },
        { name: "较上日同期", value: point.previous === null ? "—"
          : `${point.today > point.previous ? "+" : ""}${formatAmount(point.today - point.previous)}` },
      ]}
    />
  );
}

const fundingSeries: readonly Series<FlowPoint>[] = [
  { label: "超大单", color: "up", value: (point) => point.super_large },
  { label: "大单", color: "accent", value: (point) => point.large },
  { label: "中单", color: "amber", value: (point) => point.medium },
  { label: "小单", color: "violet", value: (point) => point.small },
];

export function FundingChart({ points }: { points: readonly FlowPoint[] }) {
  return (
    <SeriesPlot
      label="分时资金累计净额"
      points={points}
      session="mainland"
      reference={0}
      format={(value) => `${value > 0 ? "+" : ""}${formatAmount(value)}`}
      series={fundingSeries}
    />
  );
}
