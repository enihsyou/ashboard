import { useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { ignoreKey, inspectionIndex } from '../keyboard-nav'
import type { TipPosition } from './ChartTip'

type Inspection = { index: number; position: TipPosition }

interface InspectionOptions {
  width: number
  x: (index: number) => number
  anchorYRatio: number
  indexAt: (pointerX: number) => number | undefined
  count: number
  initial: number
  onToggle?: () => void
}

export function useInspection({ width, x, anchorYRatio, indexAt, count, initial, onToggle }: InspectionOptions) {
  const [active, setActive] = useState<Inspection>()
  const [pinned, setPinned] = useState(false)
  const [pointerFocus, setPointerFocus] = useState(false)

  function clear() {
    setPinned(false)
    setActive(undefined)
  }

  function inspect(event: MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    const index = indexAt((event.clientX - rect.left) * (width / rect.width))
    if (index !== undefined) return { index, position: { x: event.clientX, y: event.clientY, dialog: event.currentTarget.closest('dialog') } }
  }

  function select(plot: HTMLDivElement, index: number) {
    const rect = plot.getBoundingClientRect()
    setPinned(true)
    setActive({ index, position: {
      dialog: plot.closest('dialog'),
      x: rect.left + x(index) * (rect.width / width),
      y: rect.top + anchorYRatio * rect.height,
    } })
  }

  const handlers = {
    'data-pinned': pinned,
    'data-pointer-focus': pointerFocus,
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      if (!pinned && event.pointerType !== 'touch') setActive(inspect(event))
    },
    // Native click is suppressed when a touch becomes a scroll.
    onClick(event: MouseEvent<HTMLDivElement>) {
      // Keep focus for blur dismissal, including after a second click unpins the tip.
      setPointerFocus(true)
      if (pinned) return clear()
      const point = inspect(event)
      if (!point) return
      event.currentTarget.focus({ preventScroll: true })
      setActive(point)
      setPinned(true)
    },
    onPointerLeave() {
      if (!pinned) setActive(undefined)
    },
    onFocus(event: React.FocusEvent<HTMLDivElement>) {
      if (event.relatedTarget instanceof Element && event.relatedTarget.matches('.index-switch') &&
        event.currentTarget.matches(':focus-visible')) select(event.currentTarget, initial)
    },
    onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
      if (ignoreKey(event.nativeEvent) || event.target !== event.currentTarget) return
      setPointerFocus(false)
      if (!pinned && event.key === ' ' && onToggle) {
        event.preventDefault()
        if (!event.repeat) onToggle()
        return
      }
      if (!pinned && event.key !== 'Enter') return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        clear()
        event.currentTarget.closest<HTMLElement>('.index-tile, .rank-row, li[data-event-id]')?.focus()
        return
      }
      const index = inspectionIndex(event.key, count, event.key === 'Enter' ? initial : active?.index ?? initial)
      if (index === undefined && !event.key.startsWith('Arrow') && event.key !== ' ') return
      event.preventDefault()
      event.stopPropagation()
      if (index !== undefined) select(event.currentTarget, index)
    },
    onBlur() {
      setPointerFocus(false)
      clear()
    },
  }
  return { active, handlers }
}
