import { useState, type ReactNode } from 'react'
import { chartTitles, copy } from '../copy'
import { ChartHelp } from '../charts/ChartHelp'
import { DialogHeader } from '../ui/SettingsDialog'
import { HelpIcon } from '../ui/Icon'

type Props = {
  topic: 'analysis' | 'demo'
  name: string
  code: string
  quote?: ReactNode
  children?: ReactNode
  onClose: () => void
}

export function AnalysisHeader({ topic, name, code, quote, children, onClose }: Props) {
  const [help, showHelp] = useState(false)
  const demo = topic === 'demo'
  const helpLabel = demo ? '演示帮助' : copy.chartHelp
  return (
    <DialogHeader title={demo ? '演示' : '分析'} onClose={onClose}>
      <h2>
        <span className='security-name-text'>{name}</span>
        <small>{code}</small>
        {quote}
        <span className='ad-tag'>{chartTitles[topic]}</span>
      </h2>
      {children && <div className='ad-toolbar'>{children}</div>}
      <button className='dialog-icon' aria-label={helpLabel} title={helpLabel} aria-haspopup='dialog' onClick={() => showHelp(true)}>
        <HelpIcon />
      </button>
      {help && <ChartHelp topic={topic} onClose={() => showHelp(false)} />}
    </DialogHeader>
  )
}
