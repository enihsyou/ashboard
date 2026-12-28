import { OverlayScrollbar } from './OverlayScrollbar'
import { useLayoutEffect, useId, useRef, type ComponentProps, type ReactNode } from 'react'
import '../styles/alert-dialog.css'

type Props = {
  title: string
  controls: ReactNode
  children: ReactNode
  onClose: () => void
} & Pick<ComponentProps<'dialog'>, 'onKeyDown' | 'onCancel' | 'onDragOver' | 'onDrop'>

export function SettingsDialog({ title, controls, children, onClose, onCancel, ...events }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useLayoutEffect(() => {
    const element = dialog.current!
    element.querySelector('.alert-scopes button[aria-pressed="true"]')?.setAttribute('autofocus', '')
    element.showModal()
    return () => element.close()
  }, [])

  return <dialog className="alert-dialog" ref={dialog} aria-labelledby={titleId} {...events}
    onCancel={event => {
      // Cancelling a file picker also bubbles a cancel event from its input.
      if (event.target === event.currentTarget) (onCancel ?? onClose)(event)
    }}>
    <div>
      <header>
        <h2 id={titleId}>{title}</h2>
        {controls}
        <button className="alert-close" aria-label={'关闭' + title} onClick={onClose}>×</button>
      </header>
      <div className="alert-body">{children}</div>
    </div>
    <OverlayScrollbar />
  </dialog>
}

export function Choices<T extends string>({ label, options, value, onChange, className = 'alert-scopes' }: {
  label: string
  options: readonly (T | { key: T; title: string })[]
  value: T
  onChange: (key: T) => void
  className?: string
}) {
  return <div className={className} role="group" aria-label={label}>
    {options.map(option => {
      const { key, title } = typeof option === 'string' ? { key: option, title: option } : option
      return <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}>
        {title}
      </button>
    })}
  </div>
}
