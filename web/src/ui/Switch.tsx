import type { ComponentProps } from 'react'
import '../styles/switch.css'

type Props = Pick<ComponentProps<'input'>, 'id' | 'aria-label' | 'aria-labelledby' | 'aria-describedby' | 'aria-disabled' | 'disabled'> & {
  label?: string
  partial?: boolean
  checked: boolean
  onChange: (checked: boolean) => void
}

export function Switch({ label, partial, onChange, ...props }: Props) {
  const input = (
    <input
      className='app-switch'
      {...props}
      type='checkbox'
      role={partial ? 'checkbox' : 'switch'}
      ref={input => {
        if (input) input.indeterminate = !!partial
      }}
      onChange={event => onChange(event.currentTarget.checked)}
    />
  )
  return label ? (
    <label className='switch-label'>
      {label}
      {input}
    </label>
  ) : (
    input
  )
}
