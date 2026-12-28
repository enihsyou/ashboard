import { Icon, HistoryIcon } from '../ui/Icon'
import type { SecurityRef } from '../contract'
import type { MarketAnomalyAlertConfig } from '../config/config-transfer'
import { AlertBatch } from './AlertBatch'
import type { BatchRecipe, BatchScopeKey } from './alert-batch'
import { useState } from 'react'
import { shanghai } from '../market/index-catalog'
import { useQuoteView } from '../securities/use-quote-view'
import { availableTypes } from './anomaly-types'
import { AnomalyPreferenceEditor, MarketVoiceEditor, StockAnomalyEditor } from '../panels/anomaly-filter'
import { AlertHistory } from './AlertHistory'
import type { AlertEntry } from './alert-history'
import { EtfEditor } from '../etf/EtfEditor'
import { QuoteRules, RulePanel } from './RulePanel'
import { flow, quoteGroups } from './alert-rules'
import { SecurityPicker } from '../securities/SecurityPicker'
import { useSecuritySearch } from '../securities/use-security-search'
import type { AlertBook, Rule } from './alert-book'
import type { MarketView } from '../market/market-sync'
import { Choices, SettingsDialog } from '../ui/SettingsDialog'
import type { Target as AlertTarget } from './target-catalog'

const scopes = ['大盘', '指数', '个股', 'ETF', '异动'] as const
const anomalyScopes = ['全市场', '市场异动', '按个股'] as const
type Scope = typeof scopes[number]
const batchScopeKey: Record<Scope, BatchScopeKey> = { 大盘: 'market', 指数: 'index', 个股: 'stock', ETF: 'etf', 异动: 'stock' }

const stocks = quoteGroups('stock')
const indexes = quoteGroups('index')
const funding = [flow]

type Props = {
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

export function AlertDialog({
  hidden, onHiddenChange, marketAnomalies, onMarketAnomaliesChange, snapshot, rules, book, initialSymbol, history, template, onTemplateChange, onChange, onClose,
}: Props) {
  const { catalog } = book
  const securities = [...catalog.securities.values()]
  const targets = securities.filter(item => item.kind === 'stock')
  const funds = securities.filter(item => item.kind === 'etf')
  const [panel, setPanel] = useState<'batch' | 'history'>()
  const initialKind = catalog.securities.get(initialSymbol)?.kind
  const [anomalyScope, setAnomalyScope] = useState<typeof anomalyScopes[number]>(initialKind === 'stock' ? '按个股' : '全市场')
  const initialMarket = catalog.market.find(item => item.symbol === initialSymbol)
  const [scope, setScope] = useState<Scope>(
    initialMarket ? '大盘'
      : initialSymbol === 'marketAnomalies' || initialKind === 'stock' ? '异动'
      : initialKind === 'etf' ? 'ETF' : '个股',
  )
  const [index, setIndex] = useState(shanghai.symbol)
  const [market, setMarket] = useState<typeof catalog.market[number]>(initialMarket ?? catalog.market[0])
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
    } else if (target.kind === 'funding' || target.kind === 'breadth') {
      setScope('大盘')
      setMarket(target)
    }
  }

  function targetSelect<T extends AlertTarget>(options: readonly T[], value: string, select: (target: T) => void) {
    return <div className="alert-target">
      <select value={value} aria-label="监控对象" onChange={event => select(options[event.target.selectedIndex]!)}>
        {options.map(({ symbol, name }) => {
          const count = ruleCount(symbol, book)
          return <option key={symbol} value={symbol}>{name}{count ? ' (' + count + ')' : ''}</option>
        })}
      </select>
    </div>
  }

  function openStockAnomalies() {
    setAnomalyScope('按个股')
    setScope('异动')
  }

  function selectStock(item: SecurityRef) {
    setStock(item.symbol)
    if (scope === '异动') setAnomalyScope('按个股')
  }

  function stockTarget() {
    if (!stock) return <div className="alert-target stock-target">
      {scope === '异动' ? '添加自选股后可设置本股提醒' : '请先在自选关注中添加股票'}
    </div>
    const selecting = scope === '异动' && anomalyScope !== '按个股'
    return <div className="alert-target stock-target">
      <SecurityPicker label="监控对象" value={selecting ? undefined : stock} search={search} onSelect={selectStock}
        placeholder="选择自选股设置本股提醒"
        count={scope === '个股' ? symbol => ruleCount(symbol, book) : undefined} />
      {scope === '个股'
        ? <button type="button" title="本股异动提醒" aria-label="本股异动提醒"
            onClick={openStockAnomalies}>
            <Icon><path d="M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3zM10 20q2 2 4 0" /></Icon>异动提醒
          </button>
        : !selecting && <button type="button" onClick={() => setScope('个股')}>自定义报警 ›</button>}
    </div>
  }

  function content() {
    switch (scope) {
      case 'ETF':
        return <EtfEditor {...common} key={fundSelection} funds={funds} initialFund={initialFund}
          live={snapshot?.phase === 'open'} />
      case '大盘':
        return <>
          {targetSelect(catalog.market, market.symbol, setMarket)}
          <RulePanel {...common} resetKey={market.symbol + snapshot?.trade_date}
            target={market} groups={market.kind === 'funding' ? funding : []}
            breadth={snapshot?.breadth} fundingTime={snapshot?.funding.feed.as_of} price={snapshot?.funding.current?.main_net}
            points={snapshot?.funding.points.map(({ time, main_net }) => ({ time, value: main_net })) ?? []} />
        </>
      case '指数':
        return <>
          {targetSelect(catalog.indexes, index, item => setIndex(item.symbol))}
          <QuoteRules {...common} target={catalog.indexes.find(item => item.symbol === index)!} groups={indexes} quote={snapshot?.quotes[index]} />
        </>
      case '个股':
        return <>
          {stockTarget()}
          {stock && <StockRules rules={rules} snapshot={snapshot} target={stock} onChange={onChange} />}
        </>
      case '异动':
        return <>
          {stockTarget()}
          <Choices label="异动范围" className="alert-scopes anomaly-scopes"
            options={anomalyScopes} value={anomalyScope} onChange={setAnomalyScope} />
          {anomalyScope === '按个股' && stock && <StockAnomalyEditor target={stock} hidden={hidden}
            marketAnomalies={marketAnomalies} book={book} rules={rules} onChange={onChange} />}
          {anomalyScope === '全市场' && <AnomalyPreferenceEditor hidden={hidden} onChange={onHiddenChange}
            marketAnomalies={marketAnomalies} onMarketAnomaliesChange={onMarketAnomaliesChange} />}
          {anomalyScope === '市场异动' && <MarketVoiceEditor value={marketAnomalies} onChange={onMarketAnomaliesChange} />}
        </>
    }
  }

  function cancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    const tips = event.currentTarget.querySelectorAll<HTMLElement>(
      '.alert-help:not([data-dismissed]):is(:hover, :focus-within)',
    )
    if (!tips.length) return onClose()
    event.preventDefault()
    tips.forEach(tip => { tip.dataset.dismissed = '' })
  }

  const controls = <>
    <Choices label="报警范围" options={scopes} value={scope} onChange={setScope} />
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
  </>

  return <SettingsDialog title="报警设置" onClose={onClose} onCancel={cancel} controls={controls}>
    {panel === 'batch' && <AlertBatch rules={rules} book={book} anomalyTotal={availableTypes(hidden).total}
      initialScope={batchScopeKey[scope]} template={template} onTemplateChange={onTemplateChange}
      onOpenTarget={openTarget} onChange={onChange} onClose={() => setPanel(undefined)} />}
    {panel === 'history' && <AlertHistory entries={history} onClose={() => setPanel(undefined)} />}
    {content()}
  </SettingsDialog>
}

function ruleCount(symbol: string, book: AlertBook) {
  return book.bySymbol.get(symbol)?.filter(rule => rule.kind !== 'anomaly').length ?? 0
}

function StockRules({ rules, onChange, snapshot, target }: Pick<Props, 'snapshot' | 'rules' | 'onChange'> & {
  target: SecurityRef
}) {
  const { quote, loading } = useQuoteView(snapshot?.trade_date, target.symbol, snapshot?.phase === 'open')
  return <QuoteRules {...{ target, rules, onChange, quote, loading }} date={snapshot?.trade_date} groups={stocks} />
}
