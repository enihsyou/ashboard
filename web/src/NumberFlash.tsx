import 'brightpixels'
import { createElement, use, useLayoutEffect, useRef, useState } from 'react'
import { Hdr } from './hdr'
import { createNumberFlash, priceHighlight } from './number-flash'

export function NumberFlash({ value, displayed, directional = false }: {
  value?: number | null
  displayed: string
  directional?: boolean
}) {
  const hdr = use(Hdr)
  const highlight = directional && hdr?.price ? priceHighlight(hdr.gain) : null
  const peak = highlight?.opacity ?? 0
  const layer = useRef<HTMLSpanElement>(null)
  const background = useRef<HTMLSpanElement>(null)
  const [update] = useState(createNumberFlash)

  useLayoutEffect(() => {
    const shape = layer.current!.querySelector<HTMLElement>('bright-shape')
    const flash = shape ? { shape, opacity: peak } : undefined
    update(background.current!, value, displayed, directional, flash)
  }, [update, value, displayed, directional, peak])

  return (
    <span className="number-flash" ref={layer} aria-hidden="true">
      <span className="number-flash-background" ref={background} />
      {highlight && createElement('bright-shape', {
        shape: 'rect', radius: '0', intensity: highlight.intensity,
      })}
    </span>
  )
}
