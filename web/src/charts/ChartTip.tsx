import { createPortal } from "react-dom";

export interface TipPosition {
  x: number;
  y: number;
}

export interface TipRow {
  name: string;
  value: string;
  color?: string;
}

interface ChartTipProps {
  position: TipPosition;
  heading: string;
  rows: readonly TipRow[];
}

export function ChartTip({ position, heading, rows }: ChartTipProps) {
  const width = Math.min(196, window.innerWidth - 12);
  const left = Math.min(position.x + 12, window.innerWidth - width - 6);
  const fitsBelow = position.y + 42 + rows.length * 24 < window.innerHeight;
  const vertical = fitsBelow ? { top: position.y + 10 } : { bottom: window.innerHeight - position.y + 6 };

  return createPortal(
    <div className="charts-tip" role="tooltip" style={{ left: Math.max(6, left), width, ...vertical }}>
      <strong className={heading.includes('.') ? 'decimal' : undefined}>{heading}</strong>
      <dl>
        {rows.map(({ name, value, color }, index) => (
          <div key={`${name}-${index}`}>
            <dt>{color && <i className={`charts-${color}`} aria-hidden="true" />}{name}</dt>
            <dd className={value.includes('.') ? 'decimal' : undefined}>{value}</dd>
          </div>
        ))}
      </dl>
    </div>, document.body,
  );
}
