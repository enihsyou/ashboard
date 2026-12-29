import { useRef } from 'react'
import { SegmentedControl } from '../ui/SegmentedControl'
import { price, stepLabel } from './profile-labels'
import { useProfileWheel } from './useProfileWheel'

export type StepChoice = { manual?: number; change: (step?: number) => void }

export function ProfileStep({ steps, automatic, manual, change }: StepChoice & { steps: number[]; automatic?: number }) {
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

  const options = choices.map(value => ({
    key: value,
    title: price(value),
    ariaLabel: price(value) + ' 元/档' + (value === automatic ? '，自动' : ''),
    hint: value === automatic ? '随视野自动调整' : undefined,
    recommended: value === automatic,
  }))
  return <SegmentedControl ref={ref} label={stepLabel} unit='元' options={options} value={selected} onChange={choose} />
}
