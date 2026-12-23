import { OverlayScrollbar } from '../OverlayScrollbar'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { simulationBurst, speechLimit } from '../alert-constants'
import type { MarketView } from '../market-sync'
import type { Anomaly } from '../contract'
import { clearMarketCache } from '../market-cache'
import type { Simulation } from '../use-alerts'
import type { WatchStock } from '../stock-catalog'
import { ConfirmButton } from '../ConfirmButton'
import { DeveloperDiagnostics, DeveloperPerformance } from './developer-diagnostics'
import '../styles/developer-menu.css'

const modes = ['真实异动', '自选关注', '自定义'] as const
const presets = [
  { label: '快速拉升', direction: 'up' },
  { label: '急速下跌', direction: 'down' },
  { label: '封涨停', direction: 'up' },
  { label: '封跌停', direction: 'down' },
  { label: '大笔成交', direction: 'neutral' },
] as const

type Props = {
  events?: Anomaly[]
  quotes?: MarketView['stocks']
  stocks: WatchStock[]
  onSend: (item: Simulation) => void
}

export function DeveloperMenu({ onSimulateMarket, ...props }: Props & { onSimulateMarket?: () => void }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" popoverTarget="developer-menu" aria-label="开发模式" title="开发模式">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="4" width="20" height="16" rx="3" />
        <path d="m6 9 3 3-3 3m6 0h5" />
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
        {onSimulateMarket && <div className="clock-voice developer-action">
          <h3>分时模拟</h3>
          <button type="button" onClick={onSimulateMarket}>开始模拟</button>
        </div>}
        <h3 className="clock-voice" id="anomaly-simulator-title">异动模拟</h3>
        <Simulator {...props} />
        <DeveloperDiagnostics />
        <DeveloperPerformance />
        <div className="clock-voice developer-action">
          <h3>本地行情缓存</h3>
          <ConfirmButton className="developer-clear" question="清理本地行情缓存并刷新？"
            note="清除行情快照、上日成交额、报警历史和当日新高新低记录。保留设置和生涯统计。" confirm="清理并刷新" onConfirm={() => {
              // Clear after the market stream flushes its pending snapshot on pagehide.
              window.addEventListener('pagehide', clearMarketCache, { once: true })
              window.location.reload()
            }}>清理并刷新</ConfirmButton>
        </div>
      </>}
      <OverlayScrollbar />
    </section>
  </>
}

type Source = { fields: ReactNode; item?: Simulation; error?: string; onSelect?: () => void }

function useRecentEvent(events: Anomaly[] = [], quotes?: Props['quotes']) {
  const [chosen, setChosen] = useState<Anomaly>()
  return (): Source => {
    const recent = events.filter(item => item.kind === 'stock').sort((a, b) => b.time.localeCompare(a.time))
    // Keep the selection even after the event leaves the live window.
    if (chosen && !recent.some(item => item.id === chosen.id)) recent.unshift(chosen)
    const real = chosen ?? recent[0]
    return {
      fields: <select aria-label="选择真实异动" disabled={!real} value={real?.id ?? ''}
        onChange={event => setChosen(recent.find(row => row.id === event.target.value))}>
        {!real && <option value="">暂无个股异动</option>}
        {recent.map(row => <option key={row.id} value={row.id}>{row.time} · {row.name} · {row.label}</option>)}
      </select>,
      item: real && { ...real, changePct: quotes?.[real.symbol]?.change_pct },
      onSelect: () => setChosen(real),
    }
  }
}

function useWatchEvent(stocks: WatchStock[]) {
  const [symbol, setSymbol] = useState(stocks[0]?.symbol)
  const [preset, setPreset] = useState(0)
  return (): Source => {
    const stock = stocks.find(item => item.symbol === symbol) ?? stocks[0]
    return {
      fields: <>
        <select aria-label="选择自选关注" disabled={!stock} value={stock?.symbol ?? ''}
          onChange={event => setSymbol(event.target.value)}>
          {!stock && <option value="">暂无自选关注</option>}
          {stocks.map(row => <option key={row.symbol} value={row.symbol}>{row.name} · {row.symbol.slice(2)}</option>)}
        </select>
        <select aria-label="异动类型" value={preset} onChange={event => setPreset(Number(event.target.value))}>
          {presets.map((row, index) => <option key={row.label} value={index}>{row.label}</option>)}
        </select>
      </>,
      item: stock && { ...stock, ...presets[preset]! },
    }
  }
}

function useCustomEvent() {
  const [name, setName] = useState('平安银行')
  const [label, setLabel] = useState('快速拉升')
  const [direction, setDirection] = useState<Anomaly['direction']>('up')
  return (): Source => {
    const item = { symbol: 'test', name: name.trim(), label: label.trim(), direction }
    const tooLong = [...(item.name + '，' + item.label)].length > speechLimit
    return {
      fields: <>
        <input aria-label="股票名称" placeholder="股票名称" maxLength={speechLimit}
          value={name} onChange={event => setName(event.target.value)} />
        <input aria-label="异动内容" placeholder="异动内容" maxLength={speechLimit}
          value={label} onChange={event => setLabel(event.target.value)} />
        <select aria-label="异动方向" value={direction}
          onChange={event => setDirection(event.target.value as Anomaly['direction'])}>
          <option value="up">上涨</option><option value="down">下跌</option><option value="neutral">中性</option>
        </select>
      </>,
      error: tooLong ? `股票名称和异动内容合计最多 ${speechLimit - 1} 个字符` : undefined,
      item,
    }
  }
}

function Simulator({ events, quotes, stocks, onSend }: Props) {
  const [mode, setMode] = useState<typeof modes[number]>(stocks.length ? '自选关注' : '自定义')
  // Preserve each draft across switches, but build only the active source's options.
  const sources = {
    真实异动: useRecentEvent(events, quotes),
    自选关注: useWatchEvent(stocks),
    自定义: useCustomEvent(),
  }
  const { fields, item, error, onSelect } = sources[mode]()
  const ready = !!item?.name && !!item.label && !error
  const [sending, setSending] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearInterval(timer.current), [])

  function stop() {
    window.clearInterval(timer.current)
    setSending(false)
  }

  function send(count: 1 | typeof simulationBurst.count) {
    if (sending || !ready) return
    onSelect?.()
    onSend(item)
    if (count === 1) return

    // A burst repeats the selected event even if a newer one arrives.
    setSending(true)
    let remaining = count - 1
    timer.current = window.setInterval(() => {
      onSend(item)
      if (--remaining === 0) stop()
    }, simulationBurst.interval)
  }

  return <form className="clock-suboptions" aria-labelledby="anomaly-simulator-title" onSubmit={event => {
    event.preventDefault()
    send(1)
  }}>
    <fieldset disabled={sending}>
      <legend>异动来源</legend>
      {modes.map(source => <label key={source}>
        <input type="radio" name="source" checked={mode === source} onChange={() => setMode(source)} />
        <span>{source}</span>
      </label>)}
    </fieldset>
    <fieldset className="developer-fields" disabled={sending}>{fields}</fieldset>
    {error && <small role="alert">{error}</small>}
    <div className="developer-send">
      <button type="submit" disabled={!ready || sending}>发送一次</button>
      <button type="button" disabled={!ready && !sending} onClick={sending ? stop : () => send(simulationBurst.count)}>
        {sending ? '停止连发' : `连发 ${simulationBurst.count} 次`}
      </button>
    </div>
  </form>
}
