import { useState, type KeyboardEvent, type PointerEvent } from "react";
import type { BreadthBin, BreadthPoint } from "../contract";
import { ChartTip, type TipPosition } from "./ChartTip";
import { floorNumber } from "./geometry";
import { SeriesPlot } from "./SeriesPlot";
import { usePlotSize } from "./usePlotSize";

interface DistributionProps {
  bins: readonly BreadthBin[];
}

export function BreadthDistribution({ bins }: DistributionProps) {
  const { ref, width, height } = usePlotSize();
  const [active, setActive] = useState<{ index: number; position: TipPosition }>();
  const orderedBins = [...bins].reverse();
  const left = 2;
  const right = width - left;
  const top = 17;
  const bottom = height - 17;
  const columnWidth = (right - left) / bins.length;
  const max = Math.max(0, ...orderedBins.map((bin) => bin.count));
  const peak = orderedBins.findIndex((bin) => bin.count === max);
  const peakX = left + (peak + 0.5) * columnWidth;
  const activeBin = active ? orderedBins[active.index] : undefined;
  const tickStep = right - left >= 155 ? 5 : 10;

  function inspectPointer(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const pointerX = (event.clientX - rect.left) * (width / rect.width);
    const index = Math.floor((pointerX - left) / columnWidth);
    setActive(orderedBins[index] ? { index, position: { x: event.clientX, y: event.clientY } } : undefined);
  }

  function inspectKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      setActive(undefined);
      return;
    }
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const offset = event.key === "ArrowRight" ? 1 : -1;
    const index = active ? Math.max(0, Math.min(bins.length - 1, active.index + offset)) : 0;
    const rect = event.currentTarget.getBoundingClientRect();
    const columnX = left + columnWidth * (index + 0.5);
    setActive({ index, position: { x: rect.left + columnX * (rect.width / width), y: rect.top + rect.height / 2 } });
  }

  return (
    <div
      ref={ref}
      className="charts-plot charts-full-plot"
      role="group"
      aria-label="最新涨跌幅分布，用左右方向键查看各档"
      tabIndex={0}
      onPointerMove={inspectPointer}
      onPointerDown={inspectPointer}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setActive(undefined);
      }}
      onBlur={() => setActive(undefined)}
      onKeyDown={inspectKey}
    >
      {right > left && bottom > top && (
        <svg className="charts-svg" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
          <line className="charts-grid" x1={left} x2={right} y1={bottom} y2={bottom} />
          {max > 0 && <>
            <line className="charts-grid" x1={left} x2={right} y1={top} y2={top} />
            <text className="charts-tick" x={Math.max(18, Math.min(width - 18, peakX))} y={top - 4} textAnchor="middle">
              {floorNumber.format(max)}
            </text>
          </>}
          {orderedBins.map((bin, index) => {
            const mid = left + (index + 0.5) * columnWidth;
            const size = columnWidth * 0.76;
            const barHeight = max ? (bin.count / max) * (bottom - top) : 0;
            const color = bin.direction === "neutral" ? "muted" : bin.direction;
            const label = bin.label.replace("−", "-");
            const axisValue = Number.parseFloat(label);
            const showLabel = axisValue % tickStep === 0;
            return (
              <g key={bin.range} className={`charts-${color}`}>
                {active?.index === index && (
                  <rect className="charts-bin-highlight" x={mid - columnWidth / 2} y={top} width={columnWidth} height={bottom - top} />
                )}
                <rect className="charts-bin-bar" x={mid - size / 2} y={bottom - barHeight}
                  width={size} height={barHeight} rx={Math.min(1.5, size / 2)} />
                {showLabel && (
                  <text className="charts-tick" textAnchor="middle" x={Math.max(18, Math.min(width - 18, mid))}
                    y={height - 3}>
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

export function BreadthChart({ points }: { points: readonly BreadthPoint[] }) {
  return (
    <SeriesPlot
      label="涨跌家数分时"
      points={points}
      session="mainland"
      format={(value) => `${floorNumber.format(value)} 家`}
      series={[
        { label: "上涨", color: "up", value: (point) => point.up },
        { label: "下跌", color: "down", value: (point) => point.down },
      ]}
    />
  );
}
