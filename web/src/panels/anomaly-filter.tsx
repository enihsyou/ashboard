import { useState } from 'react'
import { createPortal } from 'react-dom'
import { anomalyGroups, anomalyLabels, availableTypes, icons } from '../anomaly-types'
import { SettingsDialog } from '../SettingsDialog'

export type AnomalyFilterProps = {
  hidden: string[]
  onChange: (hidden: string[]) => void
}

export function AnomalyFilter({ hidden, onChange, onOpen }: AnomalyFilterProps & { onOpen: () => void }) {
  const [open, setOpen] = useState(false)
  const count = anomalyLabels.length - hidden.length
  return <>
    <button type="button" className="anomaly-filter" aria-haspopup="dialog" onClick={() => { onOpen(); setOpen(true) }}>
      关注的异动类型<span>{hidden.length ? `${count} / ${anomalyLabels.length}` : '全部'} ›</span>
    </button>
    {open && createPortal(<AnomalyTypeDialog hidden={hidden} onChange={onChange}
      onClose={() => setOpen(false)} />, document.body)}
  </>
}

type DialogProps = AnomalyFilterProps & {
  stock?: { symbol: string; name: string }
  disabled?: string[]
  onClose: () => void
}

export function AnomalyTypeDialog({ hidden, onChange, stock, disabled = [], onClose }: DialogProps) {
  const { count, total } = availableTypes(disabled, hidden)
  function selectAll(selected: boolean) {
    // Bulk changes leave the stock's choices for globally disabled types intact.
    onChange(anomalyLabels.filter(label => disabled.includes(label) ? hidden.includes(label) : !selected))
  }

  return <SettingsDialog title={stock ? '个股异动提醒' : '关注的异动类型'} onClose={onClose}
    controls={<>
      <small>已选 {count}/{total}</small>
      <button type="button" onClick={() => selectAll(true)}>全选</button>
      <button type="button" onClick={() => selectAll(false)}>全不选</button>
    </>}>
    {stock ? <strong className="stock-name-text">{stock.name} · {stock.symbol.slice(2)}</strong> : <small>取消勾选后，列表和自选关注提醒都会忽略该类型</small>}
    {disabled.length > 0 && <p><small>灰色类型已在「关注的异动类型」中关闭</small></p>}
    {anomalyGroups.map(({ name, options }) => <fieldset className="anomaly-options" key={name}>
      <legend>{name}</legend>
      {options.map(([label, icon, description]) => {
        const locked = disabled.includes(label)
        const selected = !locked && !hidden.includes(label)
        return <label key={label}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={icons[icon]} />
          </svg>
          <span>{label}<small>{description}</small></span>
          <input type="checkbox" disabled={locked} checked={selected} onChange={() => onChange(selected
            ? [...hidden, label] : hidden.filter(item => item !== label))} />
        </label>
      })}
    </fieldset>)}
  </SettingsDialog>
}
