// Brightpixels caps intensity at 16. Above 4×, increase the overlay's share instead.
export function priceHighlight(gain: number) {
  const intensity = Math.min(16, 4 * gain)
  return { intensity, opacity: .16 * (4 * gain / intensity) }
}

const flashTiming = { duration: 280, easing: 'ease-out' }

export function createNumberFlash() {
  let previous: { value: number; displayed: string } | null = null
  let running: Animation | undefined
  let runningHdr: Animation | undefined

  return (
    layer: HTMLElement,
    value: number | null | undefined,
    displayed: string,
    directional = true,
    hdr?: { shape: HTMLElement; opacity: number },
  ) => {
    const last = previous
    previous = value == null ? null : { value, displayed }
    if (last && value != null && last.displayed === displayed) return

    running?.cancel()
    runningHdr?.cancel()
    running = undefined
    runningHdr = undefined
    if (!last || value == null || value === last.value || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    if (directional) {
      layer.dataset.direction = value > last.value ? 'up' : 'down'
    }
    if (hdr) {
      hdr.shape.setAttribute('color', getComputedStyle(layer).backgroundColor)
      runningHdr = hdr.shape.animate([{ opacity: hdr.opacity }, { opacity: 0 }], flashTiming)
    }
    running = layer.animate([{ opacity: .14 }, { opacity: 0 }], flashTiming)
  }
}
