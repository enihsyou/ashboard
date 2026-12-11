import type { FlowPoint, TurnoverPoint } from "../contract";
import { formatAmount as formatSignedAmount } from "../presentation";
import { formatAmount, minuteOfDay } from "./geometry";
import { SeriesPlot, type Series } from "./SeriesPlot";

const turnoverSeries: readonly Series<TurnoverPoint>[] = [
  { label: "今日", color: "accent", revealOnArrival: true, value: (point) => point.today },
  { label: "上一交易日", color: "muted", dashed: true, revealOnArrival: true, value: (point) => point.previous },
];

export function TurnoverChart({ points }: { points: readonly TurnoverPoint[] }) {
  return (
    <SeriesPlot
      label="累计成交额"
      points={points}
      session="mainland"
      hideTimeLabels
      reference={0}
      format={formatAmount}
      series={turnoverSeries}
      detail={(point) => point.today === null ? [] : [
        { name: "单分钟", value: point.minute === null ? "—" : formatAmount(point.minute) },
        { name: "较前一分钟", value: point.minute_change === null ? "—"
          : `${point.minute_change > 0 ? "+" : ""}${formatAmount(point.minute_change)}` },
        { name: "较上日同刻", value: point.previous === null ? "—"
          : `${point.today > point.previous ? "+" : ""}${formatAmount(point.today - point.previous)}` },
      ]}
    />
  );
}

type FundingPoint = FlowPoint & { minuteChange: number | null };

const fundingSeries: readonly Series<FundingPoint>[] = [
  { label: "主力净流入", color: "accent", value: (point) => point.main_net },
];

const formatFlow = (value: number) =>
  `${formatSignedAmount(value, true)}${Math.abs(value) < 1e4 ? "元" : ""}`;

export function FundingChart({ points }: { points: readonly FlowPoint[] }) {
  const fundingPoints = points.map((point, index): FundingPoint => {
    const previous = points[index - 1];
    if (previous == null || previous.main_net == null || point.main_net == null) {
      return { ...point, minuteChange: null };
    }

    const minutesApart = minuteOfDay(point.time) - minuteOfDay(previous.time);
    const followsRecess = previous.time === "11:30" && (point.time === "13:00" || point.time === "13:01");
    return {
      ...point,
      minuteChange: minutesApart === 1 || followsRecess ? point.main_net - previous.main_net : null,
    };
  });

  return (
    <SeriesPlot
      label="主力净流入分时"
      points={fundingPoints}
      session="mainland"
      reference={0}
      format={formatFlow}
      series={fundingSeries}
      baselineBars={(point) => point.minuteChange}
      baselineBarFill={0.9}
      detail={(point) => [{
        name: "较前一分钟",
        value: point.minuteChange === null ? "—" : formatFlow(point.minuteChange),
      }]}
    />
  );
}
