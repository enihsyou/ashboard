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
  const layer = useRef<HTMLSpanElement>(null)
  const [update] = useState(createNumberFlash)

  useLayoutEffect(() => {
    update(layer.current!, value, displayed, directional)
  }, [update, value, displayed, directional])

  return (
    <span className="number-flash" ref={layer} aria-hidden="true">
      {highlight && createElement('bright-shape', {
        shape: 'rect', radius: '0', intensity: highlight.intensity,
        style: { '--shape-opacity': highlight.opacity },
      })}
    </span>
  )
}
