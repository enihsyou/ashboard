import { AlertBatch } from './AlertBatch'
import { Switch } from './Switch'
import { useId, useState } from 'react'
import { mainlandIndexes, shanghai } from './index-catalog'
import { useQuoteView } from './use-quote-view'
import { availableTypes } from './anomaly-types'
import { AnomalyTypeDialog } from './panels/anomaly-filter'
import { AlertHistory } from './AlertHistory'
import type { AlertEntry } from './alert-history'
import { EtfEditor } from './EtfEditor'
import type { EtfData } from './etf'
import { QuoteRules, RulePanel } from './RulePanel'
import { flow, quoteGroups } from './alert-rules'
import { AlertStockPicker } from './AlertStockPicker'
import type { Rule } from './alert-engine'
import type { MarketSnapshot } from './contract'
import { isEtfSymbol, type WatchStock } from './stock-catalog'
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
  const shares = watchlist.filter(item => !isEtfSymbol(item.symbol))
  const watched = new Set(shares.map(item => item.symbol))
  const targets = new Map(shares.map(item => [item.symbol, item]))
  for (const { symbol, stockName } of rules) {
    if (stockName && !targets.has(symbol)) targets.set(symbol, { symbol, name: stockName })
  }
  const funds = watchlist.filter(item => isEtfSymbol(item.symbol))
  const initialFund = funds.find(item => item.symbol === initialSymbol)
  const [panel, setPanel] = useState<'batch' | 'history'>()
  const [scope, setScope] = useState<Scope>(initialSymbol === 'funding' ? '大盘' : initialFund ? 'ETF' : '个股')
  const [index, setIndex] = useState(shanghai.symbol)
  const [selection, setStock] = useState(initialSymbol)
  const stock = targets.get(selection) ?? targets.values().next().value
  const common = { rules, onChange, date: snapshot?.trade_date }

  function content() {
    switch (scope) {
      case 'ETF':
        return <EtfEditor funds={funds} initialFund={initialFund} live={snapshot?.phase === 'open'} data={etfs} date={snapshot?.trade_date} rules={rules} onChange={onChange} />
      case '大盘':
        return <RulePanel key={snapshot?.trade_date} rules={rules} onChange={onChange} symbol="funding" groups={funding}
          date={snapshot?.trade_date} breadth={snapshot?.breadth} fundingTime={snapshot?.funding.feed.as_of} price={snapshot?.funding.current?.main_net}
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
        if (!stock) return <p>请先在自选关注中添加股票</p>
        return <>
          <div className="alert-target">
            <AlertStockPicker value={stock.symbol} options={targetOptions([...targets.values()], rules)} onChange={setStock} />
          </div>
          <StockRules rules={rules} snapshot={snapshot} symbol={stock.symbol} hidden={hidden} target={stock}
            watched={watched.has(stock.symbol)} onChange={next => onChange(watched.has(stock.symbol) ? next :
              next.map(rule => rule.symbol === stock.symbol ? { ...rule, stockName: stock.name } : rule))} />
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
        <button type="button" className="alert-batch-trigger" title="批量管理" aria-label="批量管理"
          aria-haspopup="dialog" onClick={() => setPanel('batch')}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m3 6 1.5 1.5L8 4M12 6h9M3 12l1.5 1.5L8 10M12 12h9M3 18l1.5 1.5L8 16M12 18h9" />
          </svg>
        </button>
        <button type="button" className="alert-history-trigger" title="报警历史" aria-label="报警历史"
          aria-haspopup="dialog" onClick={() => setPanel('history')}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 4v5h5M3.5 9a9 9 0 1 1 .6 7M12 7v5l3.5 2" />
          </svg>
        </button>
      </>}>
      {panel === 'batch' && <AlertBatch rules={rules} watchlist={watchlist} anomalies={availableTypes(hidden).total > 0}
        onChange={onChange} onClose={() => setPanel(undefined)} />}
      {panel === 'history' && <AlertHistory entries={history} onClose={() => setPanel(undefined)} />}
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

function StockRules({ symbol, rules, onChange, snapshot, target, hidden, watched }: Target & {
  target: WatchStock; hidden: string[]; watched: boolean
}) {
  const { quote, loading } = useQuoteView(snapshot?.trade_date, symbol, snapshot?.phase === 'open')
  const stockAlertId = useId()
  const [showTypes, setShowTypes] = useState(false)
  const anomaly = rules.find(rule => rule.kind === 'anomaly' && rule.symbol === symbol)
  const enabled = anomaly?.enabled ?? watched
  const excluded = anomaly?.excludedTypes ?? []
  const { count, total } = availableTypes(hidden, excluded)
  function updateAnomaly(enabled: boolean, excludedTypes: string[]) {
    const remaining = rules.filter(rule => rule !== anomaly)
    if (watched ? !enabled || excludedTypes.length : enabled) {
      remaining.push({
        id: anomaly?.id ?? 'anomaly-' + symbol, symbol, kind: 'anomaly', enabled, excludedTypes, threshold: 0, minutes: 1,
      })
    }
    onChange(remaining)
  }
  return <>
    {showTypes && <AnomalyTypeDialog stock={target} disabled={hidden} hidden={excluded}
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
      <Switch id={stockAlertId} aria-describedby={stockAlertId + '-help'}
        checked={enabled} disabled={!total}
        onChange={checked => updateAnomaly(checked, excluded)} />
    </div>
    <QuoteRules {...{ symbol, rules, onChange, quote }} date={snapshot?.trade_date} groups={stocks}
      heading="自定义报警规则" loading={loading} />
  </>
}
