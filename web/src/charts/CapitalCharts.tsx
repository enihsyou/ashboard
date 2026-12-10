import type { FlowPoint, TurnoverPoint } from "../contract";
import { formatAmount } from "./geometry";
import { SeriesPlot, type Series } from "./SeriesPlot";

function SeriesLegend<T>({ series }: { series: readonly Series<T>[] }) {
  return (
    <div className="charts-legend" aria-label="系列图例">
      {series.map((item) => (
        <span key={item.label}>
          <i className={`charts-${item.color}${item.dashed ? " charts-legend-dashed" : ""}`} aria-hidden="true" />
          {item.label}
        </span>
      ))}
    </div>
  );
}

const turnoverSeries: readonly Series<TurnoverPoint>[] = [
  { label: "今日", color: "accent", value: (point) => point.today },
  { label: "昨日同刻", color: "muted", dashed: true, value: (point) => point.previous },
];

export function TurnoverChart({ points }: { points: readonly TurnoverPoint[] }) {
  return (
    <div className="charts-with-legend">
      <SeriesPlot
        label="累计成交额"
        points={points}
        mainland
        reference={0}
        format={formatAmount}
        series={turnoverSeries}
        bars={{ series: [{ label: "单分钟成交额", color: "accent", value: (point) => point.minute }] }}
        detail={(point) => [
          { name: "单分钟", value: formatAmount(point.minute) },
          { name: "较前一分钟", value: point.minute_change === null ? "—"
            : `${point.minute_change > 0 ? "+" : ""}${formatAmount(point.minute_change)}` },
          { name: "较昨日同刻", value: point.previous === null ? "—"
            : `${point.today > point.previous ? "+" : ""}${formatAmount(point.today - point.previous)}` },
        ]}
      />
      <SeriesLegend series={turnoverSeries} />
    </div>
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
    <div className="charts-with-legend">
      <SeriesPlot
        label="分时资金累计净额"
        points={points}
        mainland
        reference={0}
        format={(value) => `${value > 0 ? "+" : ""}${formatAmount(value)}`}
        series={fundingSeries}
      />
      <SeriesLegend series={fundingSeries} />
    </div>
  );
}
