import { useEffect, useEffectEvent, type RefObject } from 'react'

type ElementRef = RefObject<HTMLElement | null>

/** 点击外部时收起浮层。传入触发按钮后还会处理 Escape 和焦点恢复，自行处理键盘的控件可省略按钮。 */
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
