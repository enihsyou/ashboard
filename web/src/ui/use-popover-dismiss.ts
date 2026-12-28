import { useEffect, useEffectEvent, type RefObject } from 'react'

type ElementRef = RefObject<HTMLElement | null>

// Controls with their own keyboard navigation handle Escape locally and omit the trigger.
export function usePopoverDismiss(open: boolean, root: ElementRef, onDismiss: () => void, trigger?: ElementRef) {
  const dismiss = useEffectEvent(onDismiss)

  useEffect(() => {
    if (!open) return

    function outside(event: PointerEvent) {
      const target = event.target as Node
      if (!root.current?.contains(target) && !trigger?.current?.contains(target)) dismiss()
    }

    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || root.current?.querySelector(':popover-open')) return
      if (root.current?.contains(document.activeElement)) trigger?.current?.focus()
      dismiss()
    }

    document.addEventListener('pointerdown', outside)
    if (trigger) document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      if (trigger) document.removeEventListener('keydown', escape)
    }
  }, [open, root, trigger])
}
