import { useId, useLayoutEffect, useRef } from 'react'
import { price, stepLabel } from './profile-labels'
import { useProfileWheel } from './useProfileWheel'

export type StepChoice = { manual?: number; change: (step?: number) => void }

export function ProfileStep({ steps, automatic, manual, change }: StepChoice & { steps: number[]; automatic?: number }) {
  const labelId = useId()
  const ref = useRef<HTMLDivElement>(null)
  // Keep common widths available on quiet stocks and retain a saved wider
  // step even when fewer trading days would normally omit it.
  const widths = new Set([...steps, 1, 2, 5, 10])
  if (manual) widths.add(manual)
  if (automatic) widths.add(automatic)
  const choices = [...widths].sort((a, b) => b - a)
  const selected = manual ?? automatic
  const current = selected === undefined ? -1 : choices.indexOf(selected)

  function choose(width: number) {
    change(width === automatic ? undefined : width)
  }

  useProfileWheel(ref, (_, inward) => {
    if (current < 0) return
    const next = choices[current + (inward ? -1 : 1)]
    if (next !== undefined) choose(next)
  })
  useLayoutEffect(() => {
    if (current < 0) return
    const strip = ref.current!
    const button = strip.children[current] as HTMLElement
    if (button.offsetLeft < strip.scrollLeft) strip.scrollLeft = button.offsetLeft
    else if (button.offsetLeft + button.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = button.offsetLeft + button.offsetWidth - strip.clientWidth
    }
  }, [current, automatic, steps.length])
  return (
    <div className='profile-steps'>
      <span id={labelId}>{stepLabel}</span>
      <div ref={ref} className='profile-segments' role='group' aria-labelledby={labelId}>
        {choices.map(s => (
          <button
            key={s}
            aria-label={price(s) + ' 元/档' + (s === automatic ? '，自动' : '')}
            title={s === automatic ? '随视野自动调整' : undefined}
            data-automatic={s === automatic || undefined}
            aria-pressed={s === selected}
            onClick={() => choose(s)}
          >
            {price(s)}
          </button>
        ))}
      </div>
      <span aria-hidden='true'>元</span>
    </div>
  )
}
