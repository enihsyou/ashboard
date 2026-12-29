import { useLayoutEffect, useRef, useState } from 'react'
import { observeSvgText, type TextSamples, type TextSizes } from './svg-text'

// Keep sample sets at module scope. The first resize delivers plot and text sizes together.
export function usePlotSize<K extends string = never>(samples?: TextSamples<K>) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0, text: {} as TextSizes<K> })

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(entries => {
      const box = entries.find(entry => entry.target === element)?.contentRect
      const text = entries.some(entry => entry.target !== element && entry.contentRect.width > 0) ? probe?.measure() : undefined
      setSize(current => ({
        width: box?.width ?? current.width,
        height: box?.height ?? current.height,
        text: text ?? current.text,
      }))
    })
    observer.observe(element)
    const probe = samples && observeSvgText(element, observer, samples)
    return () => {
      observer.disconnect()
      probe?.remove()
    }
  }, [samples])

  return { ref, ...size }
}
