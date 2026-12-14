import { useLayoutEffect, useRef, useState } from 'react'
import { createNumberRoll } from './number-roll'

export function RollingNumber({ value, displayed }: {
  value?: number | null
  displayed: string
}) {
  const container = useRef<HTMLSpanElement>(null)
  const [update] = useState(createNumberRoll)

  useLayoutEffect(() => {
    update(container.current!, value, displayed)
  }, [update, value, displayed])

  return (
    <span className="rolling-number" ref={container}>
      {Array.from(displayed, (char, index) => /\d/.test(char)
        ? <span className="digit-window" key={displayed.length - index}><span>{char}</span></span>
        : char)}
    </span>
  )
}
