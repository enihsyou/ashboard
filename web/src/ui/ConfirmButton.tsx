import { copy } from '../copy'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { usePopoverDismiss } from './use-popover-dismiss'
import '../styles/confirm-button.css'

const bubbleGap = 9
const viewportMargin = 8
const arrowEdgePadding = 14

function scrollParent(element: HTMLElement | null) {
  for (let node = element?.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node
  }
  return null
}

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
  const bubble = useRef<HTMLDivElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  usePopoverDismiss(open, root, () => setOpen(false))

  function cancel() {
    setOpen(false)
    button.current?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    const box = bubble.current
    const trigger = button.current
    if (!open || !box || !trigger) return

    if (typeof box.showPopover === 'function' && !box.matches(':popover-open')) box.showPopover()

    function position() {
      const anchor = trigger!.getBoundingClientRect()
      if (!anchor.width && !anchor.height) return setOpen(false)
      const clip = scrollParent(trigger)
      if (clip) {
        const clipRect = clip.getBoundingClientRect()
        const centerY = (anchor.top + anchor.bottom) / 2
        if (centerY < clipRect.top || centerY > clipRect.bottom) return setOpen(false)
      }

      const boxRect = box!.getBoundingClientRect()
      const scale = box!.offsetWidth > 0 ? boxRect.width / box!.offsetWidth : 1
      const width = boxRect.width
      const height = boxRect.height
      const vw = window.innerWidth
      const vh = window.innerHeight
      const below = vh - anchor.bottom - viewportMargin
      const above = anchor.top - viewportMargin
      const placeTop = below < height + bubbleGap && above > below
      const top = placeTop
        ? Math.max(viewportMargin, anchor.top - bubbleGap - height)
        : Math.min(vh - viewportMargin - height, anchor.bottom + bubbleGap)
      const left = Math.max(viewportMargin, Math.min(anchor.right - width, vw - viewportMargin - width))
      const arrowCenter = (anchor.left + anchor.width / 2 - left) / scale
      const arrow = Math.max(arrowEdgePadding, Math.min(arrowCenter, box!.offsetWidth - arrowEdgePadding))

      box!.dataset.placement = placeTop ? 'top' : 'bottom'
      box!.style.left = `${left / scale}px`
      box!.style.top = `${top / scale}px`
      box!.style.setProperty('--arrow', `${arrow}px`)
    }

    position()
    cancelButton.current?.focus({ preventScroll: true })
    const observer = new ResizeObserver(position)
    observer.observe(box)
    window.addEventListener('resize', position)
    document.addEventListener('scroll', position, { capture: true, passive: true })
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', position, { capture: true })
      if (typeof box.hidePopover === 'function' && box.matches(':popover-open')) box.hidePopover()
    }
  }, [open])

  function confirmAction(action: () => void) {
    cancel()
    action()
  }

  function cancelOnEscape(event: React.KeyboardEvent<HTMLDivElement>) {
    if (open && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      event.nativeEvent.stopPropagation()
      cancel()
    }
  }

  return (
    <div
      className={`confirm-button ${className ?? ''}`}
      ref={root}
      onKeyDown={cancelOnEscape}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
    >
      <button
        type='button'
        ref={button}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-haspopup='dialog'
        onClick={() => setOpen(!open)}
      >
        {children}
      </button>
      {open && (
        <div ref={bubble} popover='manual' className='confirm-bubble' role='dialog' aria-label={question}>
          <p>{question}</p>
          {note && <small>{note}</small>}
          <div className={alternative && 'confirm-options'}>
            <button type='button' ref={cancelButton} onClick={cancel}>
              {copy.cancel}
            </button>
            {alternative && (
              <button type='button' onClick={() => confirmAction(alternative.action)}>
                {alternative.label}
              </button>
            )}
            <button type='button' onClick={() => confirmAction(onConfirm)}>
              {confirm}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
