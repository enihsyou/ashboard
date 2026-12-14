import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import type { TipPosition } from './ChartTip'

type Inspection = { index: number; position: TipPosition }

interface InspectionOptions {
  width: number
  x: (index: number) => number
  anchorYRatio: number
  indexAt: (pointerX: number) => number | undefined
  keyIndex: (key: string, current: number | undefined) => number | undefined
}

export function useInspection({ width, x, anchorYRatio, indexAt, keyIndex }: InspectionOptions) {
  const [active, setActive] = useState<Inspection>()
  const [pinned, setPinned] = useState(false)
  const [pointerFocus, setPointerFocus] = useState(false)

  function clear() {
    setPinned(false)
    setActive(undefined)
  }

  useEffect(() => {
    if (!pinned) return
    function dismiss(event: KeyboardEvent) {
      if (event.key === 'Escape') clear()
    }
    document.addEventListener('keydown', dismiss)
    return () => document.removeEventListener('keydown', dismiss)
  }, [pinned])

  function inspect(event: MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    const index = indexAt((event.clientX - rect.left) * (width / rect.width))
    if (index !== undefined) return { index, position: { x: event.clientX, y: event.clientY, dialog: event.currentTarget.closest('dialog') } }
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
    onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
      setPointerFocus(false)
      if (event.key === 'Escape') return clear()
      const index = keyIndex(event.key, active?.index)
      if (index === undefined) return
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()
      setActive({ index, position: {
        dialog: event.currentTarget.closest('dialog'),
        x: rect.left + x(index) * (rect.width / width),
        y: rect.top + anchorYRatio * rect.height,
      } })
    },
    onBlur() {
      setPointerFocus(false)
      clear()
    },
  }
  return { active, handlers }
}
