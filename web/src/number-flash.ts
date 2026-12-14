// Brightpixels caps intensity at 16. Above 4×, increase the overlay's share instead.
export function priceHighlight(gain: number) {
  const intensity = Math.min(16, 4 * gain)
  return { intensity, opacity: .32 * (4 * gain / intensity) }
}

export function createNumberFlash() {
  let previous: { value: number; displayed: string } | null = null
  let running: Animation | undefined

  return (layer: HTMLElement, value: number | null | undefined, displayed: string, directional = true) => {
    const last = previous
    previous = value == null ? null : { value, displayed }
    if (last && value != null && last.displayed === displayed) return

    running?.cancel()
    running = undefined
    if (!last || value == null || value === last.value || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    if (directional) {
      layer.dataset.direction = value > last.value ? 'up' : 'down'
      const shape = layer.firstElementChild
      if (shape) shape.setAttribute('color', getComputedStyle(layer).backgroundColor)
    }
    running = layer.animate(
      [{ opacity: .14 }, { opacity: 0 }],
      { duration: 280, easing: 'ease-out' },
    )
  }
}
