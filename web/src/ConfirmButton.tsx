import { useRef, useState, type ReactNode } from 'react'
import { usePopoverDismiss } from './use-popover-dismiss'
import './styles/confirm-button.css'

type Props = {
  children: ReactNode
  className?: string
  label?: string
  question: string
  note?: string
  alternative?: { label: string; action: () => void }
  confirm: string
  onConfirm: () => void
}

export function ConfirmButton({ children, className, label, question, note, alternative, confirm, onConfirm }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  usePopoverDismiss(open, root, () => setOpen(false))

  function cancel() {
    setOpen(false)
    button.current?.focus({ preventScroll: true })
  }

  return <div className={`confirm-button ${className ?? ''}`} ref={root} onKeyDown={event => {
    if (open && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
  }} onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }}>
    <button type="button" ref={button} aria-label={label} title={label}
      aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>
      {children}
    </button>
    {open && <div className="confirm-bubble" role="dialog" aria-label={question}
      onFocus={event => event.currentTarget.scrollIntoView({ block: 'nearest' })}>
      <p>{question}</p>
      {note && <small>{note}</small>}
      <div className={alternative && 'confirm-options'}>
        <button type="button" autoFocus onClick={cancel}>取消</button>
        {alternative && <button type="button" onClick={() => {
          cancel()
          alternative.action()
        }}>{alternative.label}</button>}
        <button type="button" onClick={() => {
          cancel()
          onConfirm()
        }}>{confirm}</button>
      </div>
    </div>}
  </div>
}
