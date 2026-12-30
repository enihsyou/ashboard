import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'

export interface TipPosition {
  dialog?: HTMLDialogElement | null
  x: number
  y: number
}

export interface TipRow {
  name: string
  value: string
  color?: string
  gap?: boolean
}

interface ChartTipProps {
  content?: ReactNode
  pinned?: boolean
  position: TipPosition
  heading: string
  rows: readonly TipRow[]
}

const margin = 6

function tipStyle({ position, rows, content }: ChartTipProps) {
  const width = Math.min(content ? 354 : 196, window.innerWidth - 2 * margin)
  const left = Math.max(margin, Math.min(position.x + 12, window.innerWidth - width - margin))
  // The expanded ETF detail reserves space for the list and minute chart.
  if (content) return { width, left, top: Math.max(margin, Math.min(position.y + 8, window.innerHeight - 495)) }
  const gaps = rows.filter(row => row.gap).length * 6
  const fitsBelow = position.y + 42 + rows.length * 24 + gaps < window.innerHeight
  if (fitsBelow) return { width, left, top: position.y + 10 }
  return { width, left, bottom: window.innerHeight - position.y + margin }
}

export function ChartTip(props: ChartTipProps) {
  const { position, heading, rows, content, pinned } = props

  return createPortal(
    <div
      className='charts-tip'
      data-interactive={!!content && pinned}
      role='tooltip'
      onPointerDown={event => event.preventDefault()}
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      style={tipStyle(props)}
    >
      <strong>{heading}</strong>
      <dl>
        {rows.map(({ name, value, color, gap }, index) => (
          <div key={`${name}-${index}`} data-gap={gap || undefined}>
            <dt>
              {color && <i className={`charts-${color}`} aria-hidden='true' />}
              {name}
            </dt>
            <dd className={value.includes('.') ? 'decimal' : undefined}>{value}</dd>
          </div>
        ))}
      </dl>
      {content}
    </div>,
    position.dialog ?? document.body,
  )
}
