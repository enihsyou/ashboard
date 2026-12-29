import { panels } from '../copy.ts'
import type { FlowPoint } from "../contract";
import { turnoverChangePercent, type TurnoverComparison } from "../market/turnover.ts";
import { formatAmount as formatSignedAmount, formatDelta } from "../presentation.ts";
import { formatAmount, formatAmountChange } from "./chart-labels.ts";
import { timePositions } from "./geometry.ts";
import type { Series } from "./series-layout";

const turnoverSeries: Series<TurnoverComparison>[] = [
  { label: "当日", color: "accent", value: point => point.today },
  { label: "上一交易日", color: "muted", dashed: true, value: point => point.previous },
];

const changeSeries: Series<TurnoverComparison>[] = [
  { label: "较上日同刻增减幅", color: "accent", showExtrema: true, value: turnoverChangePercent },
];

export function turnoverChangeAmount({ today, previous }: TurnoverComparison) {
  return today === null || previous === null ? null : today - previous;
}

function minuteDetail(point: TurnoverComparison) {
  if (point.today === null) return [];
  return [
    { name: "单分钟", value: formatAmount(point.minute) },
    { name: "较前一分钟", value: formatAmountChange(point.minute_change) },
    { name: "较上日同刻差额", value: formatAmountChange(turnoverChangeAmount(point)) },
  ];
}

function changeDetail(point: TurnoverComparison) {
  const totals = turnoverSeries.map(({ label, value }) => ({ name: label, value: formatAmount(value(point)) }));
  return [...totals, ...minuteDetail(point)];
}

export function turnoverView(points: readonly TurnoverComparison[], showAmounts: boolean) {
  const comparable = points.some(point => turnoverChangePercent(point) !== null);
  if (comparable && !showAmounts) return {
    comparable, label: `${panels.turnover}较上日同刻增减幅，双击或按空格切换至金额`,
    series: changeSeries, detail: changeDetail,
    format: (value: number) => value === 0 ? "0%" : formatDelta(value, "%"),
  };
  return {
    comparable, label: comparable ? `${panels.turnover}，双击或按空格切换至增减幅` : panels.turnover,
    series: turnoverSeries, detail: minuteDetail, format: formatAmount,
  };
}

type FundingPoint = FlowPoint & { minuteChange: number | null };
const orderLine = { behind: true, width: 0.8 };
export const fundingSeries: Series<FundingPoint>[] = [
  { label: panels.funding, color: "accent", showExtrema: true, value: point => point.main_net },
  { ...orderLine, label: "超大单净流入", color: "up", value: point => point.super_large_net },
  { ...orderLine, label: "大单净流入", color: "amber", value: point => point.large_net },
  { ...orderLine, label: "中单净流入", color: "violet", value: point => point.medium_net },
  { ...orderLine, label: "小单净流入", color: "down", value: point => point.small_net },
];

export function formatFlow(value: number | null) {
  if (value === null) return "—";
  return `${formatSignedAmount(value, true)}${Math.abs(value) < 1e4 ? "元" : ""}`;
}

export function fundingPoints(points: readonly FlowPoint[]): FundingPoint[] {
  const positions = timePositions(points, "mainland");
  return points.map((point, i) => {
    const previous = points[i - 1];
    const consecutive = previous && positions[i]! - positions[i - 1]! === 1;
    return { ...point, minuteChange: consecutive ? point.main_net - previous.main_net : null };
  });
}
