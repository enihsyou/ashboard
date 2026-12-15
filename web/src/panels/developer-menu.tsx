import { useEffect, useRef, useState, type ReactNode } from 'react'
import { speechLimit } from '../alert-engine'
import type { Anomaly } from '../contract'
import { clearMarketCache } from '../market-cache'
import type { Simulation } from '../use-alerts'
import type { WatchStock } from '../stock-catalog'
import { ConfirmButton } from '../ConfirmButton'
import { DeveloperDiagnostics } from './developer-diagnostics'
import '../styles/developer-menu.css'

const modes = ['真实异动', '自选股', '自定义'] as const
const presets = [
  { label: '快速拉升', direction: 'up' },
  { label: '急速下跌', direction: 'down' },
  { label: '封涨停', direction: 'up' },
  { label: '封跌停', direction: 'down' },
  { label: '大笔成交', direction: 'neutral' },
] as const

type Props = {
  events?: Anomaly[]
  stocks: WatchStock[]
  onSend: (item: Simulation) => void
}

export function DeveloperMenu({ children, onSimulateMarket, ...props }: Props & { children: ReactNode; onSimulateMarket?: () => void }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" popoverTarget="developer-menu" aria-label="开发模式" title="开发模式">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m6 7-5 5 5 5m12-10 5 5-5 5M15 3 9 21" />
      </svg>
    </button>
    <section id="developer-menu" popover="auto" className="developer-menu" aria-label="开发模式"
      onToggle={event => {
        // React also delivers toggle events from the statistics disclosures here.
        if (event.target === event.currentTarget) setOpen(event.newState === 'open')
      }}>
      <div className="developer-title">
        <strong>开发模式</strong>
        <button type="button" popoverTarget="developer-menu" popoverTargetAction="hide" aria-label="关闭开发模式">×</button>
      </div>
      {open && <>
        {children}
        {onSimulateMarket && <div className="clock-voice developer-action">
          <h3>分时模拟</h3>
          <button type="button" className="simulate-market" onClick={onSimulateMarket}>开始模拟</button>
        </div>}
        <h3 className="clock-voice" id="anomaly-simulator-title">异动模拟</h3>
        <Simulator {...props} />
        <DeveloperDiagnostics />
        <div className="clock-voice developer-action">
          <h3>本地行情缓存</h3>
          <ConfirmButton className="developer-clear" question="清理本地行情缓存并刷新？"
            note="清除行情快照和上日成交额，保留设置和生涯统计。" confirm="清理并刷新" onConfirm={() => {
              // Clear after the market stream flushes its pending snapshot on pagehide.
              window.addEventListener('pagehide', clearMarketCache, { once: true })
              window.location.reload()
            }}>清理并刷新</ConfirmButton>
        </div>
      </>}
    </section>
  </>
}

function Simulator({ events, stocks, onSend }: Props) {
  const [mode, setMode] = useState<typeof modes[number]>(stocks.length ? '自选股' : '自定义')
  const [chosen, setChosen] = useState<Anomaly>()
  const [symbol, setSymbol] = useState(stocks[0]?.symbol)
  const [preset, setPreset] = useState(0)
  const [name, setName] = useState('平安银行')
  const [label, setLabel] = useState('快速拉升')
  const [direction, setDirection] = useState<Anomaly['direction']>('up')
  const [sending, setSending] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearInterval(timer.current), [])

  const recent = (events ?? []).filter(item => item.kind === 'stock').sort((a, b) => b.time.localeCompare(a.time))
  // Keep a chosen event available when it leaves the live window.
  if (chosen && !recent.some(item => item.id === chosen.id)) recent.unshift(chosen)
  const stock = stocks.find(item => item.symbol === symbol) ?? stocks[0]
  const real = chosen ?? recent[0]
  const item: Simulation | undefined = mode === '真实异动' ? real
    : mode === '自选股' ? stock && { ...stock, ...presets[preset]!, quote: null }
    : { symbol: 'test', name: name.trim(), label: label.trim(), direction, quote: null }
  const tooLong = mode === '自定义' && [...(name.trim() + '，' + label.trim())].length > speechLimit
  const ready = !!item?.name && !!item.label && !tooLong

  function send() {
    if (!ready) return
    if (mode === '真实异动') setChosen(real)
    onSend(item)
  }

  function burst() {
    if (sending) {
      window.clearInterval(timer.current)
      setSending(false)
      return
    }
    if (!ready) return
    send()
    setSending(true)
    let remaining = 2
    timer.current = window.setInterval(() => {
      onSend(item)
      if (--remaining === 0) {
        window.clearInterval(timer.current)
        setSending(false)
      }
    }, 1000)
  }

  return <form className="clock-suboptions" aria-labelledby="anomaly-simulator-title" onSubmit={event => {
    event.preventDefault()
    if (!sending) send()
  }}>
    <fieldset disabled={sending}>
      <legend>异动来源</legend>
      {modes.map(source => <label key={source}>
        <input type="radio" name="source" checked={mode === source} onChange={() => setMode(source)} />
        <span>{source}</span>
      </label>)}
    </fieldset>
    <div className="developer-fields">
      {mode === '真实异动' ? <select aria-label="选择真实异动" disabled={sending || !recent.length}
        value={real?.id ?? ''} onChange={event => setChosen(recent.find(row => row.id === event.target.value))}>
        {!recent.length && <option value="">暂无个股异动</option>}
        {recent.map(row => <option key={row.id} value={row.id}>{row.time} · {row.name} · {row.label}</option>)}
      </select> : mode === '自选股' ? <>
        <select aria-label="选择自选股" disabled={sending || !stock} value={stock?.symbol ?? ''}
          onChange={event => setSymbol(event.target.value)}>
          {!stock && <option value="">暂无自选股</option>}
          {stocks.map(row => <option key={row.symbol} value={row.symbol}>{row.name} · {row.symbol.slice(2)}</option>)}
        </select>
        <select aria-label="异动类型" disabled={sending} value={preset} onChange={event => setPreset(Number(event.target.value))}>
          {presets.map((row, index) => <option key={row.label} value={index}>{row.label}</option>)}
        </select>
      </> : <>
        <input aria-label="股票名称" placeholder="股票名称" maxLength={speechLimit} disabled={sending}
          value={name} onChange={event => setName(event.target.value)} />
        <input aria-label="异动内容" placeholder="异动内容" maxLength={speechLimit} disabled={sending}
          value={label} onChange={event => setLabel(event.target.value)} />
        <select aria-label="异动方向" disabled={sending} value={direction}
          onChange={event => setDirection(event.target.value as Anomaly['direction'])}>
          <option value="up">上涨</option><option value="down">下跌</option><option value="neutral">中性</option>
        </select>
      </>}
    </div>
    {tooLong && <small role="alert">股票名称和异动内容合计最多 {speechLimit - 1} 个字符</small>}
    <div className="developer-send">
      <button type="submit" disabled={!ready || sending}>发送一次</button>
      <button type="button" disabled={!ready && !sending} onClick={burst}>{sending ? '停止连发' : '连发 3 次'}</button>
    </div>
  </form>
}
