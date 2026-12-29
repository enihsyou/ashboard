import { createContext, use, type Dispatch } from 'react'

export type DashboardDialog =
  | { kind: 'help' | 'shortcuts' | 'history' | 'config' | 'analysts' | 'pipLayout' }
  | { kind: 'alerts'; symbol: string }

export function alertSettings(symbol = 'funding'): DashboardDialog {
  return { kind: 'alerts', symbol }
}

type Action = DashboardDialog | { kind: 'close'; target: DashboardDialog['kind'] }

export function dashboardDialog(current: DashboardDialog | undefined, action: Action) {
  if (action.kind !== 'close') return action
  // A paired device can send configuration while another dialog is open.
  return current?.kind === action.target ? undefined : current
}

export const DialogDispatch = createContext<Dispatch<Action> | null>(null)
export const ActiveDialog = createContext<DashboardDialog | undefined>(undefined)

type OpenDialog = (target: DashboardDialog) => void

export function useOpenDialog(): OpenDialog {
  return use(DialogDispatch)!
}

export function useDashboardDialogs() {
  const dialog = use(ActiveDialog)
  const dispatch = use(DialogDispatch)!
  const openDialog: OpenDialog = dispatch

  function closeIfActive(target: DashboardDialog['kind']) {
    dispatch({ kind: 'close', target })
  }

  function closeCurrent() {
    if (dialog) closeIfActive(dialog.kind)
  }

  return { dialog, openDialog, closeCurrent, closeIfActive }
}
