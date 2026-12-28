import { DashboardCapabilities } from '../dashboard-view'
import { use, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createNumberRoll } from './number-roll'

export function RollingNumber({ value, displayed }: {
  value?: number | null
  displayed: string
}) {
  const { animateNumbers } = use(DashboardCapabilities)
  return animateNumbers ? <AnimatedNumber value={value} displayed={displayed} /> :
    <span className="rolling-number">{displayed}</span>
}

function AnimatedNumber({ value, displayed }: { value?: number | null; displayed: string }) {
  const container = useRef<HTMLSpanElement>(null)
  const [roller] = useState(() => createNumberRoll())

  useLayoutEffect(() => {
    roller.update(container.current!, value, displayed)
  }, [roller, value, displayed])

  useEffect(() => () => roller.destroy(), [roller])

  return <span className="rolling-number" ref={container} />
}
