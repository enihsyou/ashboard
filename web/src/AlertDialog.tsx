import { useId, useLayoutEffect, useState } from 'react'
import { mainlandIndexes, shanghai } from './index-catalog'
import { loadQuotes, stockSeries, type StockView } from './stock-series'
import { availableTypes } from './anomaly-types'
import { AnomalyTypeDialog } from './panels/anomaly-filter'
import { AlertHistory } from './AlertHistory'
import type { AlertEntry } from './alert-history'
import { EtfEditor } from './EtfEditor'
import type { EtfData } from './etf'
import { RulePanel } from './RulePanel'
import { flow, quoteGroups, type Group } from './alert-rules'
import { AlertStockPicker } from './AlertStockPicker'
import type { Rule } from './alert-engine'
import type { MarketSnapshot, Quote } from './contract'
import type { WatchStock } from './stock-catalog'
import { SettingsDialog } from './SettingsDialog'

const scopes = ['大盘', '指数', '个股', 'ETF'] as const
type Scope = typeof scopes[number]

const stocks = quoteGroups('价格穿越', '元')
const indexes = quoteGroups('点位穿越', '点')
const funding = [flow]

type Props = {
  etfs?: EtfData
  snapshot?: MarketSnapshot
  rules: Rule[]
  watchlist: WatchStock[]
  hidden: string[]
  history: AlertEntry[]
  initialSymbol: string
  onChange: (rules: Rule[]) => void
  onClose: () => void
}

function AlertHelp({ id, label, children }: { id: string; label: string; children: string }) {
  return <span className="alert-help"
    onFocus={event => delete event.currentTarget.dataset.dismissed}
    onMouseEnter={event => delete event.currentTarget.dataset.dismissed}>
    <button type="button" aria-label={label + '说明'} aria-describedby={id}
      onClick={event => event.currentTarget.focus()}>?</button>
    <span id={id} role="tooltip">{children}</span>
  </span>
}

export function AlertDialog({ etfs, hidden, snapshot, rules, watchlist, initialSymbol, history, onChange, onClose }: Props) {
  const [showHistory, setShowHistory] = useState(false)
  const [scope, setScope] = useState<Scope>(initialSymbol === '*' ? '大盘' : '个股')
  const [index, setIndex] = useState(shanghai.symbol)
  const [stock, setStock] = useState(initialSymbol === '*' ? watchlist[0]?.symbol : initialSymbol)
  const common = { rules, onChange, snapshot }

  function content() {
    switch (scope) {
      case 'ETF':
        return <EtfEditor data={etfs} date={snapshot?.trade_date} rules={rules} onChange={onChange} />
      case '大盘':
        return <RulePanel key={snapshot?.trade_date} rules={rules} onChange={onChange} symbol="*" groups={funding}
          points={snapshot?.funding.points.map(({ time, main_net }) => ({ time, value: main_net })) ?? []} />
      case '指数':
        return <>
          <div className="alert-target">
            <select value={index} aria-label="监控对象" onChange={event => setIndex(event.target.value)}>
              {targetOptions(mainlandIndexes, rules).map(({ symbol, name, count }) => <option key={symbol} value={symbol}>
                {name}{count ? ' (' + count + ')' : ''}
              </option>)}
            </select>
          </div>
          <QuoteRules {...common} symbol={index} groups={indexes} quote={snapshot?.indexes.find(item => item.symbol === index)} />
        </>
      case '个股':
        if (!stock) return <p>请先添加自选股</p>
        return <>
          <div className="alert-target">
            <AlertStockPicker value={stock} options={targetOptions(watchlist, rules)} onChange={setStock} />
          </div>
          <StockRules {...common} symbol={stock} hidden={hidden} target={watchlist.find(item => item.symbol === stock)} />
        </>
    }
  }

  return (
    <SettingsDialog title="报警设置" onClose={onClose} onCancel={event => {
      const tips = event.currentTarget.querySelectorAll<HTMLElement>(
        '.alert-help:not([data-dismissed]):is(:hover, :focus-within)',
      )
      if (!tips.length) {
        onClose()
        return
      }
      event.preventDefault()
      tips.forEach(tip => { tip.dataset.dismissed = '' })
    }}
      controls={<>
        <div className="alert-scopes" role="group" aria-label="报警范围">
          {scopes.map(next => <button key={next} aria-pressed={scope === next} onClick={() => setScope(next)}>{next}</button>)}
        </div>
        <button type="button" className="alert-history-trigger" title="报警历史" aria-label="报警历史"
          aria-haspopup="dialog" onClick={() => setShowHistory(true)}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 4v5h5M3.5 9a9 9 0 1 1 .6 7M12 7v5l3.5 2" />
          </svg>
        </button>
      </>}>
      {showHistory && <AlertHistory entries={history} onClose={() => setShowHistory(false)} />}
      {content()}
    </SettingsDialog>
  )
}

function targetOptions(items: { symbol: string; name: string }[], rules: Rule[]) {
  const counts = new Map<string, number>()
  for (const rule of rules) {
    if (rule.kind !== 'anomaly') counts.set(rule.symbol, (counts.get(rule.symbol) ?? 0) + 1)
  }
  return items.map(item => ({ ...item, count: counts.get(item.symbol) ?? 0 }))
}

type Target = Pick<Props, 'snapshot' | 'rules' | 'onChange'> & { symbol: string }

function QuoteRules({ symbol, snapshot, quote, groups, ...props }: Target & {
  quote?: Pick<Quote, 'price' | 'points' | 'previous_close'> | null; groups: Group[]; loading?: boolean; heading?: string
}) {
  return <RulePanel {...props} symbol={symbol} groups={groups} resetKey={symbol + snapshot?.trade_date}
    price={quote?.price ?? quote?.points.at(-1)?.price} previousClose={quote?.previous_close}
    points={quote?.points.map(({ time, price, high, low, opening_price }) => ({ time, value: price, high, low, opening_price })) ?? []} />
}

function StockRules({ symbol, rules, onChange, snapshot, target, hidden }: Target & {
  target?: WatchStock; hidden: string[]
}) {
  const date = snapshot?.trade_date
  const [view, setView] = useState<StockView>()
  const live = snapshot?.phase === 'open'
  useLayoutEffect(() => {
    if (!date) return
    const series = stockSeries(date, symbol)
    const unsubscribe = series.subscribe(live ? 'live' : 'once', setView)
    void loadQuotes(date, [symbol]).catch(() => {})
    return unsubscribe
  }, [date, symbol, live])
  const quote = view && { price: view.quote?.price ?? null, previous_close: view.previousClose ?? null, points: view.points }
  const stockAlertId = useId()
  const [showTypes, setShowTypes] = useState(false)
  const anomaly = rules.find(rule => rule.kind === 'anomaly' && rule.symbol === symbol)
  const enabled = anomaly?.enabled ?? true
  const excluded = anomaly?.excludedTypes ?? []
  const { count, total } = availableTypes(hidden, excluded)
  function updateAnomaly(enabled: boolean, excludedTypes: string[]) {
    const remaining = rules.filter(rule => rule !== anomaly)
    if (!enabled || excludedTypes.length) {
      remaining.push({
        id: anomaly?.id ?? 'anomaly-' + symbol, symbol, kind: 'anomaly', enabled, excludedTypes, threshold: 0, minutes: 1,
      })
    }
    onChange(remaining)
  }
  return <>
    {showTypes && target && <AnomalyTypeDialog stock={target} disabled={hidden} hidden={excluded}
      onChange={types => updateAnomaly(enabled, types)} onClose={() => setShowTypes(false)} />}
    <div className="alert-anomaly">
      <label htmlFor={stockAlertId}>接受异动提醒</label>
      <AlertHelp id={stockAlertId + '-help'} label="接受异动提醒">
        只提醒这只股票已选且全局关注的异动。暂停提醒会保留已选类型。
      </AlertHelp>
      <button type="button" className="stock-anomaly-types" disabled={!enabled || !total}
        aria-haspopup="dialog" onClick={() => setShowTypes(true)}>
        {!total ? '全局已关闭' : count === total ? '全部类型' : `${count} / ${total} 种`} ›
      </button>
      <input id={stockAlertId} type="checkbox" role="switch" aria-describedby={stockAlertId + '-help'}
        checked={enabled} disabled={!total}
        onChange={event => updateAnomaly(event.target.checked, excluded)} />
    </div>
    <QuoteRules {...{ symbol, rules, onChange, snapshot, quote }} groups={stocks}
      heading="自定义报警规则" loading={!!date && view?.state === 'loading' && !quote?.points.length} />
  </>
}
