import { useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { ignoreKey, inspectionIndex } from '../keyboard-nav'
import type { TipPosition } from './ChartTip'

type Inspection = { index: number; position: TipPosition; pinned: boolean }
type PlotKey = ReactKeyboardEvent<HTMLDivElement>

interface InspectionOptions<T> {
  width: number
  x: (index: number) => number
  anchorYRatio: number
  indexAt: (pointerX: number) => number | undefined
  items: readonly T[]
  initial: number
  onToggle?: () => void
}

/** 统一处理指针和键盘读图。x 与 indexAt 使用图内坐标，提示框位置会换算为视口坐标。 */
export function useInspection<T>({ width, x, anchorYRatio, indexAt, items, initial, onToggle }: InspectionOptions<T>) {
  const count = items.length
  const [point, inspect] = useState<Inspection>()
  const [pointerFocus, setPointerFocus] = useState(false)
  const index = point ? Math.min(point.index, count - 1) : -1
  const active = point && index >= 0 ? { ...point, index, item: items[index]! } : undefined
  const pinned = active?.pinned ?? false

  function atPointer(event: MouseEvent<HTMLDivElement>, pinned: boolean): Inspection | undefined {
    const plot = event.currentTarget
    const rect = plot.getBoundingClientRect()
    const index = indexAt((event.clientX - rect.left) * (width / rect.width))
    if (index === undefined) return
    return { index, pinned, position: { x: event.clientX, y: event.clientY, dialog: plot.closest('dialog') } }
  }

  function select(plot: HTMLDivElement, index: number) {
    const rect = plot.getBoundingClientRect()
    inspect({
      index,
      pinned: true,
      position: {
        dialog: plot.closest('dialog'),
        x: rect.left + x(index) * (rect.width / width),
        y: rect.top + anchorYRatio * rect.height,
      },
    })
  }

  function startInspection(event: PlotKey) {
    if (event.key === ' ' && onToggle) {
      event.preventDefault()
      if (!event.repeat) onToggle()
      return
    }
    if (event.key !== 'Enter' || !count) return
    event.preventDefault()
    event.stopPropagation()
    select(event.currentTarget, initial)
  }

  function navigate(event: PlotKey, current: number) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      inspect(undefined)
      event.currentTarget.closest<HTMLElement>('.index-tile, .rank-row, li[data-event-id]')?.focus()
      return
    }
    const index = inspectionIndex(event.key, count, event.key === 'Enter' ? initial : current)
    if (index === undefined && !event.key.startsWith('Arrow') && event.key !== ' ') return
    event.preventDefault()
    event.stopPropagation()
    if (index !== undefined) select(event.currentTarget, index)
  }

  const handlers = {
    role: onToggle ? 'button' : 'group',
    onDoubleClick: onToggle,
    'data-pinned': pinned,
    'data-pointer-focus': pointerFocus,
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      if (!pinned && event.pointerType !== 'touch') inspect(atPointer(event, false))
    },
    // Native click is suppressed when a touch becomes a scroll.
    onClick(event: MouseEvent<HTMLDivElement>) {
      setPointerFocus(true)
      if (pinned) return inspect(undefined)
      const next = atPointer(event, true)
      if (!next) return
      event.currentTarget.focus({ preventScroll: true })
      inspect(next)
    },
    onPointerLeave() {
      if (!pinned) inspect(undefined)
    },
    onFocus(event: React.FocusEvent<HTMLDivElement>) {
      if (count && event.relatedTarget instanceof Element && event.relatedTarget.matches('.index-switch')) {
        select(event.currentTarget, initial)
      }
    },
    onKeyDown(event: PlotKey) {
      if (ignoreKey(event.nativeEvent) || event.target !== event.currentTarget) return
      setPointerFocus(false)
      if (active?.pinned) navigate(event, active.index)
      else startInspection(event)
    },
    onBlur() {
      setPointerFocus(false)
      inspect(undefined)
    },
  }
  return { active, handlers }
}
