import { useRef, useState } from 'react'
import type { Quote, SecurityQuote, SecurityRef } from '../contract'
import { breadthLabels, copy } from '../copy'
import { formatEtfPrice } from '../charts/chart-labels'
import { formatDelta, formatPrice, tone } from '../presentation'
import { SecurityPicker } from '../securities/SecurityPicker'
import { priceDecimals } from '../securities/security-catalog'
import { Icon } from '../ui/Icon'
import { SegmentedControl } from '../ui/SegmentedControl'
import { useWheelStep } from '../ui/use-wheel-step'
import { editedPrice, simulationChoices, wholeMarket } from './control-values'
import { useSimulation, type SimulationController } from './controller'
import './controls.css'

const directions = (
  [
    { key: 'down', title: breadthLabels.down, path: 'M4 5l15 14M8 19h11V8' },
    { key: 'random', title: '随机', path: 'M3 6h3c5 0 7 12 12 12h3m-3-3 3 3-3 3M3 18h3l3-2M15 8l3-2h3m-3-3 3 3-3 3' },
    { key: 'up', title: breadthLabels.up, path: 'M4 19 19 4M8 4h11v11' },
  ] as const
).map(({ key, title, path }) => ({
  key,
  title,
  suffix: (
    <Icon size={15}>
      <path d={path} />
    </Icon>
  ),
}))

function QuoteInput({
  label,
  text,
  value,
  step,
  change,
}: {
  label: string
  text: string
  value: number
  step: number
  change: (n: number) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [draft, edit] = useState<string>()

  function apply(delta = 0) {
    const next = editedPrice(draft, value, delta)
    edit(undefined)
    if (next !== undefined) change(next)
  }

  function adjust(up: boolean) {
    apply(up ? step : -step)
  }

  useWheelStep(input, (_, up) => adjust(up))

  return (
    <input
      ref={input}
      inputMode='decimal'
      aria-label={label}
      title={`${label}，滚轮调整或输入后按回车`}
      value={draft ?? text}
      onFocus={event => event.currentTarget.select()}
      onClick={event => event.currentTarget.select()}
      onChange={event => edit(event.currentTarget.value)}
      onBlur={() => apply()}
      onKeyDown={event => {
        if (event.key === 'Escape') edit(undefined)
        else if (event.key === 'Enter') event.currentTarget.blur()
        else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') adjust(event.key === 'ArrowUp')
        else return
        event.preventDefault()
        event.stopPropagation()
      }}
    />
  )
}

function quoteKind(quote: Quote | SecurityQuote | undefined) {
  return quote && 'kind' in quote ? quote.kind : 'index'
}

function Target({ simulation, watchlist }: { simulation: SimulationController; watchlist: SecurityRef[] }) {
  const [query, setQuery] = useState('')
  const choices = simulationChoices(query, watchlist, simulation.catalog)
  const quote = simulation.symbol ? simulation.quote(simulation.symbol) : undefined
  const kind = quoteKind(quote)
  const format = kind === 'etf' ? formatEtfPrice : formatPrice
  const scale = 10 ** priceDecimals(kind)
  const tick = 1 / scale
  const close = quote?.previous_close
  const pct = quote?.change_pct

  function setPrice(price: number) {
    const ticks = Math.round(price * scale)
    if (ticks > 0 && Number.isSafeInteger(ticks) && ticks / scale !== quote?.price) simulation.setPrice(ticks / scale)
  }

  return (
    <div className='simulation-target'>
      <SecurityPicker
        label='选择模拟标的，输入名称或代码搜索'
        search={{ query, setQuery, choices, empty: !choices.length }}
        value={quote ?? wholeMarket}
        onSelect={item => simulation.select(item.symbol || undefined)}
      >
        <Icon size={16}>
          <path d='m6 9 6 6 6-6' />
        </Icon>
      </SecurityPicker>
      {quote?.price != null && close != null && close > 0 && pct != null && (
        <div key={quote.symbol} className={'simulation-quote ' + tone(pct)}>
          <QuoteInput label='现价' text={format(quote.price)} value={quote.price} step={tick} change={setPrice} />
          <QuoteInput
            label={copy.changePct + '（%）'}
            text={formatDelta(pct, '%')}
            value={pct}
            step={Math.max(0.1, (100 * tick) / close)}
            change={percent => setPrice(close * (1 + percent / 100))}
          />
        </div>
      )}
    </div>
  )
}

function movePanel(event: React.PointerEvent<HTMLElement>) {
  if (event.button !== 0) return
  const handle = event.currentTarget
  const panel = handle.parentElement!
  const { left, top } = panel.getBoundingClientRect()
  const x = event.clientX - left
  const y = event.clientY - top
  handle.setPointerCapture(event.pointerId)
  handle.onpointermove = pointer => {
    // 重置会重新挂载看板，面板的位置随本页保留。
    document.documentElement.style.setProperty('--simulation-x', pointer.clientX - x + 'px')
    document.documentElement.style.setProperty('--simulation-y', pointer.clientY - y + 'px')
  }
  handle.onlostpointercapture = () => void (handle.onpointermove = null)
}

/** 位于看板外层，拖动和搜索期间保留正式看板的交互。 */
export function SimulationControls({ watchlist }: { watchlist: SecurityRef[] }) {
  const simulation = useSimulation()
  if (!simulation) return null
  const { seeking, running } = simulation
  const play = running ? '暂停模拟' : '运行模拟'

  return (
    <aside className='simulation-controls' aria-label={copy.simulation}>
      <header onPointerDown={movePanel}>
        <Icon>
          <path strokeWidth='2.7' d='M8 5h.1M8 12h.1M8 19h.1M15 5h.1M15 12h.1M15 19h.1' />
        </Icon>
        <strong>{seeking ? '快进中…' : copy.simulation}</strong>
      </header>
      <select
        className='simulation-speed'
        title='模拟倍速'
        aria-label='模拟倍速'
        value={simulation.speed}
        disabled={seeking}
        onChange={event => simulation.setSpeed(Number(event.target.value))}
      >
        {simulation.speeds.map(speed => (
          <option key={speed} value={speed}>
            {speed}×
          </option>
        ))}
      </select>
      <button type='button' disabled={seeking} title={play} aria-label={play} onClick={() => simulation.toggle()}>
        <Icon>
          <path d={running ? 'M8 5v14m8-14v14' : 'M6 4l13 8-13 8Z'} />
        </Icon>
      </button>
      <button type='button' disabled={seeking} title='重置模拟' aria-label='重置模拟' onClick={() => simulation.reset()}>
        <Icon>
          <path d='M4 10a8.4 8.4 0 1 1 1 7M4 4v6h6' />
        </Icon>
      </button>
      <button type='button' title='退出模拟' aria-label='退出模拟' onClick={() => simulation.exit()}>
        <Icon>
          <path d='M9 4H4v16h5M9 12h12m-5-5 5 5-5 5' />
        </Icon>
      </button>
      <fieldset disabled={seeking}>
        <Target simulation={simulation} watchlist={watchlist} />
        <SegmentedControl
          aria-label='走势倾向'
          name='simulation-trend'
          options={directions}
          value={simulation.trend}
          onChange={trend => simulation.setTrend(trend)}
        />
      </fieldset>
    </aside>
  )
}
