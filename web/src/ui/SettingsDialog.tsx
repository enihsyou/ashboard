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

export function DialogHeader({ title, children, onClose }: Pick<Props, 'title' | 'children' | 'onClose'>) {
  return (
    <header className='dialog-header'>
      {children}
      <button className='dialog-icon alert-close' aria-label={'关闭' + title} onClick={onClose}>
        ×
      </button>
    </header>
  )
}

/** 挂载时打开模态弹窗。子组件用 useDialogClose 关闭，确保先释放焦点再执行 onClose。 */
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
          <DialogHeader title={title} onClose={close}>
            <h2 id={titleId}>{title}</h2>
            {controls}
          </DialogHeader>
          <div className='alert-body'>{children}</div>
        </div>
        <OverlayScrollbar />
      </dialog>
    </CloseDialog>
  )
}
