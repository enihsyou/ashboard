import { createContext, use, type SyntheticEvent } from 'react'

export const CloseDialog = createContext<(() => void) | null>(null)

export function useDialogClose() {
  return use(CloseDialog)!
}

export function closeDialog(dialog: HTMLDialogElement, onClose: () => void) {
  // Release modal focus before a guide focuses another control or opens a dialog.
  dialog.close()
  onClose()
}

type CancelEvent = SyntheticEvent<HTMLDialogElement>

export function cancelDialog(event: CancelEvent, close: () => void, onCancel?: (event: CancelEvent) => void) {
  // File pickers and nested dialogs can also send cancel events.
  if (event.target !== event.currentTarget) return
  onCancel?.(event)
  if (!event.defaultPrevented) close()
}
