import { Icon } from '../ui/Icon'
import { price, range } from './profile-labels'

type Actions = {
  peak: number
  step: number
  close?: number
  closeDate?: string
  pickPeak: () => void
  pickClose: () => void
  drawing: boolean
  toggleDrawing: () => void
  back?: () => void
  reset?: () => void
}

export function ProfileActions({ actions }: { actions?: Actions }) {
  const peak = actions && range(actions.peak, actions.step)
  const close = actions?.close === undefined ? undefined : price(actions.close)
  return <div className="profile-controls profile-actions">
    <button className="profile-peak" disabled={!actions} title={peak && peak + ' 元'} onClick={actions?.pickPeak}>
      峰值{actions ? <> {price(actions.peak)}{actions.step > 1 && <span>–{price(actions.peak + actions.step - 1)}</span>}</>
        : <i className="profile-value-placeholder" />}
    </button>
    <button className="profile-close" disabled={!close} title={actions?.closeDate} onClick={actions?.pickClose}>
      {actions?.closeDate && <span>{actions.closeDate} </span>}收盘{actions ? ' ' + (close ?? '—') : <i className="profile-value-placeholder" />}
    </button>
    <button className="profile-zoom" disabled={!actions} aria-pressed={actions?.drawing ?? false}
      aria-label="框选放大" title="框选放大" onClick={actions?.toggleDrawing}>
      <Icon size={16}><path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6M8 12h8m-4-4v8" /></Icon>
    </button>
    <button aria-label="上一步" title="上一步 (Esc)" disabled={!actions?.back} onClick={actions?.back}>
      <Icon size={16}><path d="m9 5-6 6 6 6M3 11h11a6 6 0 0 1 6 6v2" /></Icon>
    </button>
    <button disabled={!actions?.reset} onClick={actions?.reset}>全景</button>
  </div>
}
