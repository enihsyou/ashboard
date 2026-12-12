import { useLayoutEffect, useRef } from 'react'

export function useNumberFlash<T extends HTMLElement>(
  value: number | null | undefined,
  displayed: string,
  directional = false,
) {
  const element = useRef<T>(null)
  const previous = useRef<{ value: number; displayed: string } | null>(null)
  const running = useRef<Animation | undefined>(undefined)

  useLayoutEffect(() => {
    const last = previous.current
    previous.current = value == null ? null : { value, displayed }
    if (last?.displayed === displayed) return

    running.current?.cancel()
    if (value == null || !last || value === last.value || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const color = directional ? (value > last.value ? 'var(--up)' : 'var(--down)') : 'var(--accent)'
    running.current = element.current?.animate(
      [{ backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)` }, { backgroundColor: 'transparent' }],
      { duration: 280, easing: 'ease-out' },
    )
  }, [directional, displayed, value])

  return element
}
