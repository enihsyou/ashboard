import { useState } from 'react'
import { createPortal } from 'react-dom'
import { anomalyGroups, anomalyLabels, icons } from '../anomaly-types'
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
    {open && createPortal(<SettingsDialog title="关注的异动类型" onClose={() => setOpen(false)}
      controls={<>
        <small>已选 {count}/{anomalyLabels.length}</small>
        <button type="button" onClick={() => onChange([])}>全选</button>
        <button type="button" onClick={() => onChange(anomalyLabels)}>全不选</button>
      </>}>
      <small>同时用于异动列表和自选股异动提醒</small>
      {anomalyGroups.map(({ name, options }) => <fieldset className="anomaly-options" key={name}>
        <legend>{name}</legend>
        {options.map(([label, icon, description]) => <label key={label}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={icons[icon]} />
          </svg>
          <span>{label}<small>{description}</small></span>
          <input type="checkbox" checked={!hidden.includes(label)}
            onChange={event => onChange(event.target.checked
              ? hidden.filter(item => item !== label) : [...hidden, label])} />
        </label>)}
      </fieldset>)}
    </SettingsDialog>, document.body)}
  </>
}
