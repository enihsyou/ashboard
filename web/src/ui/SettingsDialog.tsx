import { CloseDialog, cancelDialog, closeDialog } from './dialog-close'
import { OverlayScrollbar } from './OverlayScrollbar'
import { useLayoutEffect, useId, useRef, type ComponentProps, type ReactNode } from 'react'
import '../styles/alert-dialog.css'

type Props = {
  title: string
  controls?: ReactNode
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

  function close() {
    closeDialog(dialog.current!, onClose)
  }

  return (
    <CloseDialog value={close}>
      <dialog
        className='alert-dialog'
        ref={dialog}
        aria-labelledby={titleId}
        {...events}
        onCancel={event => cancelDialog(event, close, onCancel)}
      >
        <div>
          <header>
            <h2 id={titleId}>{title}</h2>
            {controls}
            <button className='alert-close' aria-label={'关闭' + title} onClick={close}>
              ×
            </button>
          </header>
          <div className='alert-body'>{children}</div>
        </div>
        <OverlayScrollbar />
      </dialog>
    </CloseDialog>
  )
}

export function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
  className = 'alert-scopes',
}: {
  label: string
  options: readonly { key: T; title: string }[]
  value: T
  onChange: (key: T) => void
  className?: string
}) {
  return (
    <div className={className} role='group' aria-label={label}>
      {options.map(({ key, title }) => (
        <button key={key} type='button' aria-pressed={value === key} onClick={() => onChange(key)}>
          {title}
        </button>
      ))}
    </div>
  )
}
