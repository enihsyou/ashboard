import { useId, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react'
import '../styles/segmented-control.css'

type Option<T> = {
  key: T
  title: string
  suffix?: ReactNode
  ariaLabel?: string
  hint?: string
  disabled?: boolean
  recommended?: boolean
}

type Props<T> = {
  className?: string
  ref?: Ref<HTMLDivElement>
  options: readonly Option<T>[]
  value: T | undefined
  onChange: (value: T) => void
} & ({ label: string; unit?: string } | { 'aria-label': string })

export function SegmentedControl<T extends string | number>({ className, ref, options, value, onChange, ...name }: Props<T>) {
  const labelId = useId()
  const field = 'label' in name ? name : undefined
  const selected = useRef<HTMLButtonElement>(null)
  const current = options.findIndex(option => option.key === value)

  useLayoutEffect(() => {
    const button = selected.current
    if (!button) return
    const strip = button.parentElement!
    if (button.offsetLeft < strip.scrollLeft) strip.scrollLeft = button.offsetLeft
    else if (button.offsetLeft + button.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = button.offsetLeft + button.offsetWidth - strip.clientWidth
    }
  }, [current, value, options.length])

  const buttons = (
    <div
      ref={ref}
      className={className ? 'segmented-control ' + className : 'segmented-control'}
      role='group'
      aria-label={'aria-label' in name ? name['aria-label'] : undefined}
      aria-labelledby={field && labelId}
    >
      {options.map(option => (
        <button
          key={option.key}
          ref={option.key === value ? selected : undefined}
          type='button'
          aria-label={option.ariaLabel ?? (field?.unit ? `${option.title} ${field.unit}` : undefined)}
          title={option.hint}
          disabled={option.disabled}
          data-recommended={option.recommended || undefined}
          aria-pressed={option.key === value}
          onClick={() => onChange(option.key)}
        >
          {option.title}
          {option.suffix}
        </button>
      ))}
    </div>
  )
  if (!field) return buttons
  return (
    <div className='segmented-field'>
      <span id={labelId}>{field.label}</span>
      {buttons}
      {field.unit && <span aria-hidden='true'>{field.unit}</span>}
    </div>
  )
}
