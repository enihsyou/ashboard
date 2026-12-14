import { useState } from "react";
import { turnoverChangePercent } from "../turnover";
import type { FlowPoint, TurnoverPoint } from "../contract";
import { formatAmount as formatSignedAmount, formatDelta } from "../presentation";
import { formatAmount, minuteOfDay } from "./geometry";
import { SeriesPlot, type Series } from "./SeriesPlot";

const turnoverSeries: readonly Series<TurnoverPoint>[] = [
  { label: "当日", color: "accent", value: (point) => point.today },
  { label: "上一交易日", color: "muted", dashed: true, value: (point) => point.previous },
];

const changeSeries: readonly Series<TurnoverPoint>[] = [
  { label: "较上日同刻增减幅", color: "accent", showExtrema: true, value: turnoverChangePercent },
];

function turnoverChangeAmount({ today, previous }: TurnoverPoint) {
  return today === null || previous === null ? null : today - previous;
}

export function TurnoverChart({ points }: { points: readonly TurnoverPoint[] }) {
  const [showAmounts, setShowAmounts] = useState(false);
  const comparable = points.some((point) => turnoverChangePercent(point) !== null);
  const percent = comparable && !showAmounts;
  return (
    <SeriesPlot
      label={percent ? "累计成交额较上日同刻增减幅，双击或按回车、空格切换至金额" :
        comparable ? "累计成交额，双击或按回车、空格切换至增减幅" : "累计成交额"}
      onToggle={comparable ? () => setShowAmounts((current) => !current) : undefined}
      minAxisRadius={percent ? 1 : undefined}
      points={points}
      session="mainland"
      hideTimeLabels
      reference={0}
      baselineBars={turnoverChangeAmount}
      format={percent ? (value) => value === 0 ? "0%" : formatDelta(value, "%") : formatAmount}
      series={percent ? changeSeries : turnoverSeries}
      detail={(point) => {
        if (point.today === null) return [];
        const change = turnoverChangeAmount(point);
        return [
          ...(percent ? turnoverSeries.map(({ label, value }) => {
            const amount = value(point);
            return { name: label, value: amount === null ? "—" : formatAmount(amount) };
          }) : []),
          { name: "单分钟", value: point.minute === null ? "—" : formatAmount(point.minute) },
          { name: "较前一分钟", value: point.minute_change === null ? "—"
            : `${point.minute_change > 0 ? "+" : ""}${formatAmount(point.minute_change)}` },
          { name: "较上日同刻差额", value: change === null ? "—"
            : `${change > 0 ? "+" : ""}${formatAmount(change)}` },
        ];
      }}
    />
  );
}

type FundingPoint = FlowPoint & { minuteChange: number | null };

const fundingSeries: readonly Series<FundingPoint>[] = [
  { label: "主力净流入", color: "accent", width: 2.3, showExtrema: true, value: (point) => point.main_net },
  // Browser snapshots saved before the extra series omit these fields.
  { label: "超大单净流入", color: "up", behind: true, value: (point) => point.super_large_net ?? null },
  { label: "大单净流入", color: "amber", behind: true, value: (point) => point.large_net ?? null },
  { label: "中单净流入", color: "violet", behind: true, value: (point) => point.medium_net ?? null },
  { label: "小单净流入", color: "down", behind: true, value: (point) => point.small_net ?? null },
];

const formatFlow = (value: number) =>
  `${formatSignedAmount(value, true)}${Math.abs(value) < 1e4 ? "元" : ""}`;

export function FundingChart({ points }: { points: readonly FlowPoint[] }) {
  const fundingPoints = points.map((point, index): FundingPoint => {
    const previous = points[index - 1];
    if (!previous) {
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
    <>
      <div className="charts-flow-legend">
        {fundingSeries.map(({ label, color }) => (
          <span key={label}><i className={`charts-${color}`} />{label.replace("净流入", "")}</span>
        ))}
      </div>
      <SeriesPlot
        label="大盘资金净流入分时"
        points={fundingPoints}
        session="mainland"
        reference={0}
        format={formatFlow}
        series={fundingSeries}
        baselineBars={(point) => point.minuteChange}
        baselineBarFill={0.9}
        detail={(point) => [{
          name: "主力较前一分钟",
          value: point.minuteChange === null ? "—" : formatFlow(point.minuteChange),
        }]}
      />
    </>
  );
}
