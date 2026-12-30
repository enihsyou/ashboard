import { createContext, use, type SyntheticEvent } from 'react'

export const CloseDialog = createContext<(() => void) | null>(null)

export function useDialogClose() {
  return use(CloseDialog)!
}

/** 先释放原生弹窗的模态焦点再执行回调，供帮助跳转和连续打开弹窗时使用。 */
export function closeDialog(dialog: HTMLDialogElement, onClose: () => void) {
  // Release modal focus before a guide focuses another control or opens a dialog.
  dialog.close()
  onClose()
}

type CancelEvent = SyntheticEvent<HTMLDialogElement>

/** 只处理当前弹窗的取消事件。onCancel 可调用 preventDefault 阻止关闭。 */
export function cancelDialog(event: CancelEvent, close: () => void, onCancel?: (event: CancelEvent) => void) {
  // File pickers and nested dialogs can also send cancel events.
  if (event.target !== event.currentTarget) return
  onCancel?.(event)
  if (!event.defaultPrevented) close()
}
