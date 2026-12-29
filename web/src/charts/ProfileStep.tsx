import { useLayoutEffect, useRef } from 'react'
import { price } from './profile-labels'
import { useProfileWheel } from './useProfileWheel'

export type StepChoice = { manual?: number; change: (step?: number) => void }

export function ProfileStep({ steps, automatic, manual, change }: StepChoice & { steps: number[]; automatic?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  // Keep common widths available on quiet stocks and retain a saved wider
  // step even when fewer trading days would normally omit it.
  const widths = new Set([...steps, 1, 2, 5, 10])
  if (manual) widths.add(manual)
  const choices = [undefined, ...[...widths].sort((a, b) => b - a)]
  const current = choices.indexOf(manual)
  useProfileWheel(ref, (_, inward) => {
    const next = current + (inward ? -1 : 1)
    if (next >= 0 && next < choices.length) change(choices[next])
  })
  useLayoutEffect(() => {
    const strip = ref.current!
    const button = strip.children[current] as HTMLElement
    if (button.offsetLeft < strip.scrollLeft) strip.scrollLeft = button.offsetLeft
    else if (button.offsetLeft + button.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = button.offsetLeft + button.offsetWidth - strip.clientWidth
    }
  }, [current, automatic, steps.length])
  return (
    <div ref={ref} className='profile-segments profile-steps' role='group' aria-label='每档价格（元）'>
      {choices.map(s => (
        <button
          key={s ?? 'auto'}
          aria-label={s ? price(s) + ' 元/档' : '自动档'}
          title={s || !automatic ? undefined : '自动 · ' + price(automatic) + ' 元/档'}
          data-current={!manual && !!s && s === automatic}
          aria-pressed={s === manual}
          onClick={() => change(s)}
        >
          {s ? price(s) : '自动'}
        </button>
      ))}
    </div>
  )
}
