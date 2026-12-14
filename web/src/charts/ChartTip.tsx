import type { ReactNode } from "react";
import { createPortal } from "react-dom";

export interface TipPosition {
  dialog?: HTMLDialogElement | null;
  x: number;
  y: number;
}

export interface TipRow {
  name: string;
  value: string;
  color?: string;
}

interface ChartTipProps {
  content?: ReactNode;
  pinned?: boolean;
  position: TipPosition;
  heading: string;
  rows: readonly TipRow[];
}

export function ChartTip({ position, heading, rows, content, pinned }: ChartTipProps) {
  const width = Math.min(content ? 354 : 196, window.innerWidth - 12);
  const left = Math.min(position.x + 12, window.innerWidth - width - 6);
  const fitsBelow = position.y + 42 + rows.length * 24 < window.innerHeight;
  const vertical = content
    ? { top: Math.max(6, Math.min(position.y + 8, window.innerHeight - 495)) }
    : fitsBelow ? { top: position.y + 10 } : { bottom: window.innerHeight - position.y + 6 };

  return createPortal(
    <div className="charts-tip" data-interactive={!!content && pinned} role="tooltip"
      onPointerDown={event => event.preventDefault()} onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()} style={{ left: Math.max(6, left), width, ...vertical }}>
      <strong className={heading.includes('.') ? 'decimal' : undefined}>{heading}</strong>
      <dl>
        {rows.map(({ name, value, color }, index) => (
          <div key={`${name}-${index}`}>
            <dt>{color && <i className={`charts-${color}`} aria-hidden="true" />}{name}</dt>
            <dd className={value.includes('.') ? 'decimal' : undefined}>{value}</dd>
          </div>
        ))}
      </dl>
      {content}
    </div>, position.dialog ?? document.body,
  );
}
