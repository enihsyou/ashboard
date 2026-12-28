import { useEffect, useEffectEvent, type RefObject } from 'react'

// A wheel notch is usually ~100 px. Accumulate small trackpad events so a
// single gesture doesn't cross every price step.
const threshold = 48
const gestureGap = 180

export function useProfileWheel(ref: RefObject<HTMLElement | null>, turn: (event: WheelEvent, inward: boolean) => void) {
  const handle = useEffectEvent(turn)
  useEffect(() => {
    const element = ref.current!
    let delta = 0
    let time = 0
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
      event.preventDefault()
      if (event.timeStamp - time > gestureGap || delta * event.deltaY < 0) delta = 0
      time = event.timeStamp
      delta += event.deltaMode ? Math.sign(event.deltaY) * threshold : event.deltaY
      if (Math.abs(delta) < threshold) return
      handle(event, delta < 0)
      delta = 0
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [ref])
}
