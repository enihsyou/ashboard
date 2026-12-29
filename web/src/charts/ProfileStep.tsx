import { SegmentedControl } from '../ui/SegmentedControl'
import { price, stepLabel } from './profile-labels'

export type StepChoice = { manual?: number; change: (step?: number) => void }

export function ProfileStep({ steps, automatic, manual, change }: StepChoice & { steps: number[]; automatic?: number }) {
  // Keep common widths available on quiet stocks and retain a saved wider
  // step even when fewer trading days would normally omit it.
  const widths = new Set([...steps, 1, 2, 5, 10])
  if (manual) widths.add(manual)
  if (automatic) widths.add(automatic)
  const choices = [...widths].sort((a, b) => b - a)
  const selected = manual ?? automatic

  function choose(width: number) {
    change(width === automatic ? undefined : width)
  }

  const options = choices.map(value => ({
    key: value,
    title: price(value),
    ariaLabel: price(value) + ' 元/档' + (value === automatic ? '，自动' : ''),
    hint: value === automatic ? '随视野自动调整' : undefined,
    recommended: value === automatic,
  }))
  return <SegmentedControl wheel label={stepLabel} unit='元' options={options} value={selected} onChange={choose} />
}
