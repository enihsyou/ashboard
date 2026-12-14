export function createNumberRoll() {
  let previous: { value: number; displayed: string } | null = null
  const running: Animation[] = []

  return (
    layer: HTMLElement,
    value: number | null | undefined,
    displayed: string,
  ) => {
    const last = previous
    previous = value == null ? null : { value, displayed }
    if (last && value != null && last.displayed === displayed) return

    for (const animation of running) animation.cancel()
    running.length = 0
    if (!last || value == null || value === last.value || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const up = value > last.value
    layer.dataset.direction = up ? 'up' : 'down'
    // Align from the right so a new leading digit doesn't shift the other wheels.
    const old = last.displayed.replace(/\D/g, '')
    const digits = layer.querySelectorAll<HTMLElement>('.digit-window > span')
    let delay = 0
    for (let i = digits.length - 1; i >= 0; i--) {
      const digit = digits[i]!
      const before = old.at(i - digits.length) ?? ''
      if (before === digit.textContent) continue
      digit.dataset.before = before
      running.push(digit.animate([
        { transform: up ? 'translateY(100%)' : 'translateY(-100%)' },
        { transform: 'translateY(0)' },
      ], { duration: 190, delay, fill: 'backwards', easing: 'ease-out' }))
      delay += 32
    }
  }
}
