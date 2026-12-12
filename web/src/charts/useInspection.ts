import { useEffect, useState, type PointerEvent } from 'react'
import type { TipPosition } from './ChartTip'

type Inspection = { index: number; position: TipPosition }

export function useInspection() {
  const [active, setActive] = useState<Inspection>()
  const [pinned, setPinned] = useState(false)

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

  function handlers(inspect: (event: PointerEvent<HTMLDivElement>) => Inspection | undefined) {
    return {
      'data-pinned': pinned,
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        if (!pinned) setActive(inspect(event))
      },
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (event.button !== 0 || !event.isPrimary) return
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
      onBlur: clear,
    }
  }
  return { active, setActive, handlers }
}
