import { breadthLabels, copy, panels } from '../copy'
import { DashboardCapabilities, type DelayPreview } from '../dashboard-view'
import { SegmentedControl } from '../ui/SegmentedControl'
import { Icon } from '../ui/Icon'
import { OverlayScrollbar } from '../ui/OverlayScrollbar'
import { use, useEffect, useRef, useState, type ReactNode } from 'react'
import { simulationPresets as presets } from '../alerts/anomaly-types'
import { simulationBurst, simulationDuration, speechLimit } from '../alerts/alert-constants'
import type { MarketView } from '../market/market-sync'
import type { SecurityRef, Anomaly } from '../contract'
import { clearMarketCache } from '../market/market-cache'
import type { Simulation } from '../alerts/use-alerts'
import { ConfirmButton } from '../ui/ConfirmButton'
import { DeveloperDiagnostics } from './developer-diagnostics'
import '../styles/developer-menu.css'

const modes = [
  { key: 'recent', title: '真实异动' },
  { key: 'watchlist', title: copy.watchlist },
  { key: 'custom', title: '自定义' },
] as const

const delayOptions = [
  { key: 'off', title: '关闭' },
  { key: 'single', title: '单项', hint: panels.turnover },
  { key: 'multiple', title: '多项', hint: `${panels.turnover}、${panels.funding}` },
] as const

type Props = {
  events?: Anomaly[]
  quotes?: MarketView['stocks']
  stocks: SecurityRef[]
  onSend: (item: Simulation) => void
}

export function DeveloperMenu({
  onSimulateMarket,
  onDelayPreview,
  ...props
}: Props & { onSimulateMarket?: () => void; onDelayPreview: (preview: DelayPreview) => void }) {
  const [open, setOpen] = useState(false)
  const { showQuoteDelay, delayPreview } = use(DashboardCapabilities)
  return (
    <>
      <button type='button' popoverTarget='developer-menu' aria-label='开发模式' title='开发模式'>
        <Icon size={16}>
          <rect x='2' y='4' width='20' height='16' rx='3' />
          <path d='m6 9 3 3-3 3m6 0h5' />
        </Icon>
      </button>
      <section
        id='developer-menu'
        popover='auto'
        className='developer-menu'
        aria-label='开发模式'
        onToggle={event => {
          // React also delivers toggle events from the statistics disclosures here.
          if (event.target === event.currentTarget) setOpen(event.newState === 'open')
        }}
      >
        <div className='developer-title'>
          <strong>开发模式</strong>
          <button type='button' popoverTarget='developer-menu' popoverTargetAction='hide' aria-label='关闭开发模式'>
            ×
          </button>
        </div>
        {open && (
          <>
            {onSimulateMarket && (
              <div className='clock-voice developer-action'>
                <h3>{copy.simulation}</h3>
                <button type='button' onClick={onSimulateMarket}>
                  开始模拟
                </button>
              </div>
            )}
            {showQuoteDelay && (
              <div className='clock-voice developer-action'>
                <h3>延迟模拟 · {simulationDuration / 1000} 秒</h3>
                <SegmentedControl
                  name='delay-preview'
                  aria-label='延迟模拟'
                  options={delayOptions}
                  value={delayPreview}
                  onChange={onDelayPreview}
                />
              </div>
            )}
            <h3 className='clock-voice' id='anomaly-simulator-title'>
              异动模拟
            </h3>
            <Simulator {...props} />
            <DeveloperDiagnostics />
            <div className='clock-voice developer-action'>
              <h3>本地行情缓存</h3>
              <ConfirmButton
                className='developer-clear'
                question='清理本地行情缓存并刷新？'
                note='清除行情快照、上日成交额、报警历史和本地个股提醒记录。保留设置和运行统计。'
                confirm='清理并刷新'
                onConfirm={() => {
                  // Clear after the market stream flushes its pending snapshot on pagehide.
                  window.addEventListener('pagehide', clearMarketCache, { once: true })
                  window.location.reload()
                }}
              >
                清理并刷新
              </ConfirmButton>
            </div>
          </>
        )}
        <OverlayScrollbar />
      </section>
    </>
  )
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
      fields: (
        <select
          aria-label='选择真实异动'
          disabled={!real}
          value={real?.id ?? ''}
          onChange={event => setChosen(recent.find(row => row.id === event.target.value))}
        >
          {!real && <option value=''>暂无个股异动</option>}
          {recent.map(row => (
            <option key={row.id} value={row.id}>
              {row.time} · {row.name} · {row.label}
            </option>
          ))}
        </select>
      ),
      item: real && { ...real, changePct: quotes?.[real.symbol]?.change_pct },
      onSelect: () => setChosen(real),
    }
  }
}

function useWatchEvent(stocks: SecurityRef[]) {
  const [symbol, setSymbol] = useState(stocks[0]?.symbol)
  const [preset, setPreset] = useState(0)
  return (): Source => {
    const stock = stocks.find(item => item.symbol === symbol) ?? stocks[0]
    return {
      fields: (
        <>
          <select aria-label='选择自选关注' disabled={!stock} value={stock?.symbol ?? ''} onChange={event => setSymbol(event.target.value)}>
            {!stock && <option value=''>暂无自选关注</option>}
            {stocks.map(row => (
              <option key={row.symbol} value={row.symbol}>
                {row.name} · {row.symbol.slice(2)}
              </option>
            ))}
          </select>
          <select aria-label={copy.anomalyTypes} value={preset} onChange={event => setPreset(Number(event.target.value))}>
            {presets.map((row, index) => (
              <option key={row.label} value={index}>
                {row.label}
              </option>
            ))}
          </select>
        </>
      ),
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
      fields: (
        <>
          <input
            aria-label='股票名称'
            placeholder='股票名称'
            maxLength={speechLimit}
            value={name}
            onChange={event => setName(event.target.value)}
          />
          <input
            aria-label='异动内容'
            placeholder='异动内容'
            maxLength={speechLimit}
            value={label}
            onChange={event => setLabel(event.target.value)}
          />
          <select aria-label='异动方向' value={direction} onChange={event => setDirection(event.target.value as Anomaly['direction'])}>
            <option value='up'>{breadthLabels.up}</option>
            <option value='down'>{breadthLabels.down}</option>
            <option value='neutral'>中性</option>
          </select>
        </>
      ),
      error: tooLong ? `股票名称和异动内容合计最多 ${speechLimit - 1} 个字符` : undefined,
      item,
    }
  }
}

function Simulator({ events, quotes, stocks, onSend }: Props) {
  const [mode, setMode] = useState<(typeof modes)[number]['key']>(stocks.length ? 'watchlist' : 'custom')
  // Preserve each draft across switches, but build only the active source's options.
  const sources = {
    recent: useRecentEvent(events, quotes),
    watchlist: useWatchEvent(stocks),
    custom: useCustomEvent(),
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

  return (
    <form
      className='clock-suboptions'
      aria-labelledby='anomaly-simulator-title'
      onSubmit={event => {
        event.preventDefault()
        send(1)
      }}
    >
      <SegmentedControl name='source' label='异动来源' options={modes} value={mode} disabled={sending} onChange={setMode} />
      <fieldset className='developer-fields' disabled={sending}>
        {fields}
      </fieldset>
      {error && <small role='alert'>{error}</small>}
      <div className='developer-send'>
        <button type='submit' disabled={!ready || sending}>
          发送一次
        </button>
        <button type='button' disabled={!ready && !sending} onClick={sending ? stop : () => send(simulationBurst.count)}>
          {sending ? '停止连发' : `连发 ${simulationBurst.count} 次`}
        </button>
      </div>
    </form>
  )
}
