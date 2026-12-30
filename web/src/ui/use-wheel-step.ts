import { useEffect, useEffectEvent, type RefObject } from 'react'

// A wheel notch is usually ~100 px. Accumulate smaller trackpad movements.
const threshold = 48
const gestureGap = 180

/** 拦截纵向滚动并累计触控板的小幅位移，达到阈值后触发一次换档。传 null 停用。 */
export function useWheelStep(ref: RefObject<HTMLElement | null> | null, turn: (event: WheelEvent, up: boolean) => void) {
  const handle = useEffectEvent(turn)
  useEffect(() => {
    const element = ref?.current
    if (!element) return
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
