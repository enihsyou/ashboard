export const rollDuration = 190

// Align from the right so a new leading digit doesn't shift the other wheels.
export function digitChanges(previous: string, displayed: string) {
  const old = previous.replace(/\D/g, '')
  const digits = displayed.replace(/\D/g, '')
  const changes = []
  for (let index = digits.length - 1; index >= 0; index--) {
    const before = old.at(index - digits.length) ?? ''
    if (before !== digits[index]) changes.push({ index, before, delay: changes.length * 32 })
  }
  return changes
}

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
    const digits = layer.querySelectorAll<HTMLElement>('.digit-window > span')
    for (const { index, before, delay } of digitChanges(last.displayed, displayed)) {
      const digit = digits[index]!
      digit.dataset.before = before
      running.push(digit.animate([
        { transform: up ? 'translateY(100%)' : 'translateY(-100%)' },
        { transform: 'translateY(0)' },
      ], { duration: rollDuration, delay, fill: 'backwards', easing: 'ease-out' }))
    }
  }
}
