import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useWheelStep } from './use-wheel-step'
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
  // A named group uses native radios, including arrow navigation and form submission.
  name?: string
  sliding?: boolean
  wheel?: boolean
  disabled?: boolean
  className?: string
  options: readonly Option<T>[]
  value: T | undefined
  onChange: (value: T) => void
} & ({ label: string; unit?: string } | { 'aria-label': string })

export function SegmentedControl<T extends string | number>({
  className,
  name,
  sliding,
  wheel,
  disabled,
  options,
  value,
  onChange,
  ...caption
}: Props<T>) {
  const labelId = useId()
  const field = 'label' in caption ? caption : undefined
  const container = useRef<HTMLDivElement>(null)
  const current = options.findIndex(option => option.key === value)

  useWheelStep(wheel && !disabled && current >= 0 ? container : null, (_, up) => {
    const step = up ? -1 : 1
    for (let i = current + step; i >= 0 && i < options.length; i += step) {
      const option = options[i]!
      if (!option.disabled) return onChange(option.key)
    }
  })

  useLayoutEffect(() => {
    if (current < 0) return
    const strip = container.current!
    const item = strip.children[current] as HTMLElement
    if (item.offsetLeft < strip.scrollLeft) strip.scrollLeft = item.offsetLeft
    else if (item.offsetLeft + item.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = item.offsetLeft + item.offsetWidth - strip.clientWidth
    }
  }, [current, value, options.length])

  function segment(option: Option<T>) {
    const { key, title, suffix, hint, recommended } = option
    const selected = key === value
    const attributes = {
      disabled: disabled || option.disabled,
      'aria-label': option.ariaLabel ?? (field?.unit ? `${title} ${field.unit}` : undefined),
    }
    if (name) {
      return (
        <label key={key} title={hint} data-recommended={recommended || undefined}>
          <input type='radio' name={name} value={key} checked={selected} {...attributes} onChange={() => onChange(key)} />
          {title}
          {suffix}
        </label>
      )
    }
    return (
      <button
        key={key}
        type='button'
        title={hint}
        data-recommended={recommended || undefined}
        aria-pressed={selected}
        {...attributes}
        onClick={() => onChange(key)}
      >
        {title}
        {suffix}
      </button>
    )
  }

  const strip = (
    <div
      ref={container}
      className={className ? 'segmented-control ' + className : 'segmented-control'}
      data-slide={sliding && options.length === 2 && current >= 0 ? current : undefined}
      role={name ? 'radiogroup' : 'group'}
      aria-label={'aria-label' in caption ? caption['aria-label'] : undefined}
      aria-labelledby={field && labelId}
    >
      {options.map(segment)}
    </div>
  )
  if (!field) return strip
  return (
    <div className='segmented-field'>
      <span id={labelId}>{field.label}</span>
      {strip}
      {field.unit && <span aria-hidden='true'>{field.unit}</span>}
    </div>
  )
}
