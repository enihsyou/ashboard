import { useState, type KeyboardEvent, type PointerEvent } from "react";
import type { BreadthBin, BreadthPoint } from "../contract";
import { ChartTip, type TipPosition } from "./ChartTip";
import { floorNumber, mainlandMinute } from "./geometry";
import { SeriesPlot, type Series } from "./SeriesPlot";
import { usePlotSize } from "./usePlotSize";

interface DistributionProps {
  bins: readonly BreadthBin[];
}

function Distribution({ bins }: DistributionProps) {
  const { ref, width, height } = usePlotSize();
  const [active, setActive] = useState<{ index: number; position: TipPosition }>();
  const top = 6;
  const bottom = height - 20;
  const rowHeight = Math.max(1, (bottom - top) / bins.length);
  const max = Math.max(1, ...bins.map((bin) => bin.count));
  const activeBin = active ? bins[active.index] : undefined;

  function inspectPointer(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const pointerY = (event.clientY - rect.top) * (height / rect.height);
    const index = Math.floor((pointerY - top) / rowHeight);
    setActive(bins[index] ? { index, position: { x: event.clientX, y: event.clientY } } : undefined);
  }

  function inspectKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      setActive(undefined);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const offset = event.key === "ArrowDown" ? 1 : -1;
    const index = active ? Math.max(0, Math.min(bins.length - 1, active.index + offset)) : 0;
    const rect = event.currentTarget.getBoundingClientRect();
    const rowY = top + rowHeight * (index + 0.5);
    setActive({ index, position: { x: rect.left + rect.width / 2, y: rect.top + rowY * (rect.height / height) } });
  }

  return (
    <div
      ref={ref}
      className="charts-plot charts-distribution"
      role="group"
      aria-label="最新涨跌幅分布，用上下方向键查看各档"
      tabIndex={0}
      onPointerMove={inspectPointer}
      onPointerDown={inspectPointer}
      onPointerLeave={() => setActive(undefined)}
      onBlur={() => setActive(undefined)}
      onKeyDown={inspectKey}
    >
      {width > 41 && bottom > top && (
        <svg className="charts-svg" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
          {bins.map((bin, index) => {
            const mid = top + (index + 0.5) * rowHeight;
            const size = Math.min(12, rowHeight * 0.76);
            const color = bin.direction === "neutral" ? "muted" : bin.direction;
            const label = bin.label.replace(/^[<>≤≥]/u, "");
            const axisValue = Number.parseFloat(label.replace("−", "-"));
            const showLabel = bin.label === label && (rowHeight >= 15
              || (axisValue % 5 === 0 && (axisValue === 0 || Math.abs(axisValue) === 10 || rowHeight >= 3.6)));
            return (
              <g key={bin.range} className={`charts-${color}`}>
                {active?.index === index && (
                  <rect className="charts-bin-highlight" x={0} y={mid - rowHeight / 2} width={width} height={rowHeight} />
                )}
                <rect className="charts-bin-bar" x={1} y={mid - size / 2}
                  width={(bin.count / max) * (width - 41)} height={size} rx={Math.min(1.5, size / 2)} />
                {showLabel && (
                  <text className="charts-tick" textAnchor="end" x={width - 1}
                    y={Math.max(9, Math.min(bottom, mid + 3))}>
                    {label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}
      {active && activeBin && (
        <ChartTip heading={activeBin.range} position={active.position}
          rows={[{ name: "家数", value: floorNumber.format(activeBin.count) }]} />
      )}
    </div>
  );
}

interface BreadthChartProps extends DistributionProps {
  points: readonly BreadthPoint[];
}

interface BreadthMinute extends BreadthPoint {
  upDelta: number | null;
  downDelta: number | null;
}

const deltaBars: readonly Series<BreadthMinute>[] = [
  { label: "上涨家数较前一分钟", color: "up", value: (point) => point.upDelta },
  { label: "下跌家数较前一分钟", color: "down", value: (point) => point.downDelta },
];

export function BreadthChart({ points, bins }: BreadthChartProps) {
  const minutes: BreadthMinute[] = points.map((point, index) => {
    const prior = points[index - 1];
    const adjacent = prior && mainlandMinute(point.time) - mainlandMinute(prior.time) === 1;
    return {
      ...point,
      upDelta: adjacent ? point.up - prior.up : null,
      downDelta: adjacent ? point.down - prior.down : null,
    };
  });
  const hasDeltas = minutes.some((point) => point.upDelta !== null);

  return (
    <div className={`charts-breadth${bins.length > 0 ? " charts-breadth-with-bins" : ""}`}>
      <SeriesPlot
        label="涨跌家数分时"
        points={minutes}
        mainland
        format={(value) => `${floorNumber.format(value)} 家`}
        series={[
          { label: "上涨", color: "up", value: (point) => point.up },
          { label: "下跌", color: "down", value: (point) => point.down },
        ]}
        bars={hasDeltas ? { series: deltaBars, signed: true } : undefined}
        detail={(point) => deltaBars.flatMap((item) => {
          const delta = item.value(point);
          return delta === null ? [] : [{
            name: item.label,
            value: `${delta > 0 ? "+" : ""}${floorNumber.format(delta)} 家`,
          }];
        })}
      />
      {bins.length > 0 && <Distribution bins={bins} />}
    </div>
  );
}
