import { useLayoutEffect, useRef } from 'react'

const timing = { duration: 280, easing: 'ease-out' }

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

    const flash = element.current?.querySelector<HTMLElement>('.hdr-flash')
    if (flash) {
      flash.dataset.direction = value > last.value ? 'up' : 'down'
      running.current = flash.animate([{ opacity: .6 }, { opacity: 0 }], timing)
      return
    }

    const color = directional ? (value > last.value ? 'var(--up)' : 'var(--down)') : 'var(--accent)'
    running.current = element.current?.animate(
      [{ backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)` }, { backgroundColor: 'transparent' }],
      timing,
    )
  }, [directional, displayed, value])

  return element
}
