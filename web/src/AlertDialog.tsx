import { Icon, HistoryIcon } from './Icon'
import type { SecurityRef } from './contract'
import type { MarketAnomalyAlertConfig } from './config-transfer'
import { AlertBatch } from './AlertBatch'
import type { BatchRecipe, BatchScopeKey } from './alert-batch'
import { Switch } from './Switch'
import { useId, useState } from 'react'
import { shanghai } from './index-catalog'
import { useQuoteView } from './use-quote-view'
import { availableTypes } from './anomaly-types'
import { AnomalyPreferenceEditor, AnomalyTypeDialog } from './panels/anomaly-filter'
import { AlertHistory } from './AlertHistory'
import type { AlertEntry } from './alert-history'
import { EtfEditor } from './EtfEditor'
import type { EtfAnalysis } from './etf'
import { QuoteRules, RulePanel } from './RulePanel'
import { flow, quoteGroups } from './alert-rules'
import { SecurityPicker } from './SecurityPicker'
import { useSecuritySearch } from './use-security-search'
import type { AlertBook, Rule } from './alert-book'
import { breakoutMinutes } from './alert-constants'
import type { MarketView } from './market-sync'
import { SettingsDialog } from './SettingsDialog'
import type { Target as AlertTarget } from './target-catalog'

const scopes = ['大盘', '指数', '个股', 'ETF', '异动'] as const
type Scope = typeof scopes[number]
const batchScopeKey: Record<Scope, BatchScopeKey> = { 大盘: 'market', 指数: 'index', 个股: 'stock', ETF: 'etf', 异动: 'stock' }

const stocks = quoteGroups('stock')
const indexes = quoteGroups('index')
const funding = [flow]

type Props = {
  etfs: EtfAnalysis
  snapshot?: MarketView
  rules: Rule[]
  book: AlertBook
  hidden: string[]
  onHiddenChange: (hidden: string[]) => void
  marketAnomalies: MarketAnomalyAlertConfig
  onMarketAnomaliesChange: (next: MarketAnomalyAlertConfig) => void
  history: AlertEntry[]
  initialSymbol: string
  template: BatchRecipe
  onTemplateChange: (template: BatchRecipe) => void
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

export function AlertDialog({
  etfs, hidden, onHiddenChange, marketAnomalies, onMarketAnomaliesChange, snapshot, rules, book, initialSymbol, history, template, onTemplateChange, onChange, onClose,
}: Props) {
  const { catalog } = book
  const securities = [...catalog.securities.values()]
  const targets = securities.filter(item => item.kind === 'stock')
  const funds = securities.filter(item => item.kind === 'etf')
  const [panel, setPanel] = useState<'batch' | 'history'>()
  const [scope, setScope] = useState<Scope>(
    initialSymbol === 'funding' ? '大盘'
      : initialSymbol === 'marketAnomalies' ? '异动'
      : funds.some(item => item.symbol === initialSymbol) ? 'ETF'
      : '个股',
  )
  const [index, setIndex] = useState(shanghai.symbol)
  const [marketFocus, setMarketFocus] = useState<{ seq: number; group?: 'breakout'; target: 'funding' | 'breadth' }>({ seq: 0, target: 'funding' })
  const [selection, setStock] = useState(initialSymbol)
  const [fundSelection, setFund] = useState(initialSymbol)
  const initialFund = funds.find(item => item.symbol === fundSelection)
  const search = useSecuritySearch({ targets })
  const stock = targets.find(item => item.symbol === selection) ?? targets[0]
  const common = { rules, onChange, date: snapshot?.trade_date }

  function openTarget(target: AlertTarget) {
    setPanel(undefined)
    if (target.kind === 'stock') {
      setScope('个股')
      setStock(target.symbol)
    } else if (target.kind === 'etf') {
      setScope('ETF')
      setFund(target.symbol)
    } else if (target.kind === 'index') {
      setScope('指数')
      setIndex(target.symbol)
    } else if (target.kind === 'breadth') {
      setScope('大盘')
      setMarketFocus(prev => ({ seq: prev.seq + 1, group: 'breakout', target: 'breadth' }))
    } else {
      setScope('大盘')
      setMarketFocus(prev => ({ seq: prev.seq + 1, target: 'funding' }))
    }
  }

  function content() {
    switch (scope) {
      case 'ETF':
        return <EtfEditor key={fundSelection} configured={book.volumes} funds={funds} initialFund={initialFund} live={snapshot?.phase === 'open'} analysis={etfs} date={snapshot?.trade_date} rules={rules} onChange={onChange} />
      case '大盘':
        return <RulePanel key={`${snapshot?.trade_date ?? ''}-${marketFocus.seq}`} rules={rules} onChange={onChange}
          target={catalog.market[0]} groups={funding}
          initialGroup={marketFocus.group} initialMarketTarget={marketFocus.target}
          date={snapshot?.trade_date} breadth={snapshot?.breadth} fundingTime={snapshot?.funding.feed.as_of} price={snapshot?.funding.current?.main_net}
          points={snapshot?.funding.points.map(({ time, main_net }) => ({ time, value: main_net })) ?? []} />
      case '指数':
        return <>
          <div className="alert-target">
            <select value={index} aria-label="监控对象" onChange={event => setIndex(event.target.value)}>
              {catalog.indexes.map(({ symbol, name }) => {
                const count = ruleCount(symbol, book)
                return <option key={symbol} value={symbol}>{name}{count ? ' (' + count + ')' : ''}</option>
              })}
            </select>
          </div>
          <QuoteRules {...common} target={catalog.indexes.find(item => item.symbol === index)!} groups={indexes} quote={snapshot?.quotes[index]} />
        </>
      case '个股':
        if (!stock) return <p>请先在自选关注中添加股票</p>
        return <>
          <div className="alert-target">
            <SecurityPicker label="监控对象" value={stock} search={search} onSelect={item => setStock(item.symbol)}
              count={symbol => ruleCount(symbol, book)} />
          </div>
          <StockRules rules={rules} snapshot={snapshot} symbol={stock.symbol} hidden={hidden} target={stock}
            watched={catalog.watched.has(stock.symbol)} onChange={onChange} />
        </>
      case '异动':
        return <AnomalyPreferenceEditor hidden={hidden} onChange={onHiddenChange}
          marketAnomalies={marketAnomalies} onMarketAnomaliesChange={onMarketAnomaliesChange} />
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
          <Icon>
            <path d="m3 6 1.5 1.5L8 4M12 6h9M3 12l1.5 1.5L8 10M12 12h9M3 18l1.5 1.5L8 16M12 18h9" />
          </Icon>
        </button>
        <button type="button" className="alert-history-trigger" title="报警历史" aria-label="报警历史"
          aria-haspopup="dialog" onClick={() => setPanel('history')}>
          <HistoryIcon />
        </button>
      </>}>
      {panel === 'batch' && <AlertBatch rules={rules} book={book} anomalyTotal={availableTypes(hidden).total}
        initialScope={batchScopeKey[scope]} template={template} onTemplateChange={onTemplateChange}
        onOpenTarget={openTarget} onChange={onChange} onClose={() => setPanel(undefined)} />}
      {panel === 'history' && <AlertHistory entries={history} onClose={() => setPanel(undefined)} />}
      {content()}
    </SettingsDialog>
  )
}

function ruleCount(symbol: string, book: AlertBook) {
  return book.bySymbol.get(symbol)?.filter(rule => rule.kind !== 'anomaly').length ?? 0
}

type Target = Pick<Props, 'snapshot' | 'rules' | 'onChange'> & { symbol: string }

function StockRules({ symbol, rules, onChange, snapshot, target, hidden, watched }: Target & {
  target: SecurityRef; hidden: string[]; watched: boolean
}) {
  const { quote, loading } = useQuoteView(snapshot?.trade_date, symbol, snapshot?.phase === 'open')
  const stockAlertId = useId()
  const [showTypes, setShowTypes] = useState(false)
  const anomaly = rules.find(rule => rule.kind === 'anomaly' && rule.target.symbol === symbol)
  const enabled = anomaly?.enabled ?? watched
  const excluded = anomaly?.excludedTypes ?? []
  const { count, total } = availableTypes(hidden, excluded)
  function updateAnomaly(enabled: boolean, excludedTypes: string[]) {
    const remaining = rules.filter(rule => rule !== anomaly)
    if (enabled !== watched || excludedTypes.length) {
      remaining.push({
        id: anomaly?.id ?? 'anomaly-' + symbol, target, kind: 'anomaly', enabled, excludedTypes, threshold: 0, minutes: breakoutMinutes,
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
    <QuoteRules {...{ target, rules, onChange, quote }} date={snapshot?.trade_date} groups={stocks}
      heading="自定义报警规则" loading={loading} />
  </>
}
