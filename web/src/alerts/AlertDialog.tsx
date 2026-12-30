import { SegmentedControl } from '../ui/SegmentedControl'
import { copy, dialogs } from '../copy'
import { Icon, HistoryIcon } from '../ui/Icon'
import type { SecurityRef } from '../contract'
import type { MarketAnomalyAlertConfig } from '../config/config-transfer'
import { AlertBatch } from './AlertBatch'
import type { BatchRecipe } from './alert-batch'
import { useState } from 'react'
import { shanghai } from '../market/index-catalog'
import { useQuoteView } from '../securities/use-quote-view'
import { AnomalyPreferenceEditor, MarketVoiceEditor, StockAnomalyEditor } from '../panels/anomaly-filter'
import { AlertHistory } from './AlertHistory'
import type { AlertEntry } from './alert-history'
import { EtfEditor } from '../etf/EtfEditor'
import { QuoteRules, RulePanel } from './RulePanel'
import { flow, quoteGroups } from './alert-rules'
import { SecurityPicker } from '../securities/SecurityPicker'
import { useSecuritySearch } from '../securities/use-security-search'
import type { AlertBook, Rule } from './alert-book'
import { mainlandQuote, type MarketView } from '../market/market-sync.ts'
import { SettingsDialog } from '../ui/SettingsDialog'
import { targetScope, targetScopes, type Target, type TargetScope } from './target-catalog'

const scopes = [...targetScopes, { key: 'anomaly', title: '异动' }] as const
const anomalyScopes = [
  { key: 'all', title: '全市场' },
  { key: 'market', title: copy.marketAnomalies },
  { key: 'stock', title: '按个股' },
] as const
type Selection = { [K in TargetScope]?: AlertBook['catalog'][K][number] }
type Scope = (typeof scopes)[number]['key']
type AnomalyScope = (typeof anomalyScopes)[number]['key']

function initialScope(book: AlertBook, symbol: string): Scope {
  if (symbol === 'marketAnomalies') return 'anomaly'
  const { catalog } = book
  if (catalog.market.some(item => item.symbol === symbol)) return 'market'
  if (catalog.index.some(item => item.symbol === symbol)) return 'index'
  const security = catalog.securities.get(symbol)
  if (!security) return 'stock'
  return security.kind === 'stock' ? 'anomaly' : 'etf'
}

const stocks = quoteGroups('stock')
const indexes = quoteGroups('index')
const fundingGroups = [flow]

type Props = {
  snapshot?: MarketView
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
  hidden,
  onHiddenChange,
  marketAnomalies,
  onMarketAnomaliesChange,
  snapshot,
  book,
  initialSymbol,
  history,
  template,
  onTemplateChange,
  onChange,
  onClose,
}: Props) {
  const { catalog, rules } = book
  const [panel, setPanel] = useState<'batch' | 'history'>()
  const [scope, setScope] = useState<Scope>(() => initialScope(book, initialSymbol))
  const [anomalyScope, setAnomalyScope] = useState<AnomalyScope>(() =>
    catalog.securities.get(initialSymbol)?.kind === 'stock' ? 'stock' : 'all',
  )
  const activeScope = scope === 'anomaly' ? 'stock' : scope
  const [selected, setSelected] = useState<Selection>(() => ({
    [activeScope]: catalog[activeScope].find(item => item.symbol === initialSymbol),
  }))
  const market = selected.market ?? catalog.market[0]
  const index = selected.index ?? catalog.index.find(item => item.symbol === shanghai.symbol)!
  const stock = catalog.stock.find(item => item.symbol === selected.stock?.symbol) ?? catalog.stock[0]
  const fund = selected.etf ?? catalog.etf[0]
  const search = useSecuritySearch({ targets: catalog.stock })
  const changes = { rules, onChange }
  const common = { ...changes, date: snapshot?.trade_date }
  const nestedDialog = { onClose: () => setPanel(undefined) }

  function selectTarget(target: Target) {
    const key = targetScope(target)
    setSelected({ ...selected, [key]: target })
    return key
  }

  function openTarget(target: Target) {
    nestedDialog.onClose()
    const key = selectTarget(target)
    setScope(key)
  }

  function ruleCount(symbol: string) {
    return book.bySymbol.get(symbol)?.filter(rule => rule.kind !== 'anomaly').length ?? 0
  }

  function targetSelect(options: readonly Target[], value: string) {
    return (
      <div className='alert-target'>
        <select value={value} aria-label='监控对象' onChange={event => selectTarget(options[event.target.selectedIndex]!)}>
          {options.map(({ symbol, name }) => {
            const count = ruleCount(symbol)
            return (
              <option key={symbol} value={symbol}>
                {name}
                {count > 0 && ` (${count})`}
              </option>
            )
          })}
        </select>
      </div>
    )
  }

  function openStockAnomalies() {
    setAnomalyScope('stock')
    setScope('anomaly')
  }

  function selectStock(item: SecurityRef) {
    selectTarget(item)
    if (scope === 'anomaly') setAnomalyScope('stock')
  }

  function stockTarget() {
    if (!stock)
      return (
        <div className='alert-target stock-target'>
          {scope === 'anomaly' ? `添加自选股后可设置${copy.stockReminder}` : `请先在${copy.watchlist}中添加股票`}
        </div>
      )
    const selecting = scope === 'anomaly' && anomalyScope !== 'stock'
    return (
      <div className='alert-target stock-target'>
        <SecurityPicker
          label='监控对象'
          value={selecting ? undefined : stock}
          search={search}
          onSelect={selectStock}
          placeholder={`选择自选股设置${copy.stockReminder}`}
          count={scope === 'stock' ? ruleCount : undefined}
        />
        {scope === 'stock' ? (
          <button type='button' title={copy.stockReminder} aria-label={copy.stockReminder} onClick={openStockAnomalies}>
            <Icon>
              <path d='M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3zM10 20q2 2 4 0' />
            </Icon>
            即时提醒
          </button>
        ) : (
          !selecting && (
            <button type='button' onClick={() => setScope('stock')}>
              自定义报警 ›
            </button>
          )
        )}
      </div>
    )
  }

  function marketSource() {
    if (market.kind === 'breadth') return { groups: [], breadth: snapshot?.breadth, points: [] }
    const funding = snapshot?.funding
    return {
      groups: fundingGroups,
      fundingTime: funding?.feed.as_of,
      price: funding?.current?.main_net,
      points: funding?.points.map(({ time, market }) => ({ time, value: market.main_net })) ?? [],
    }
  }

  function content() {
    switch (scope) {
      case 'etf':
        return <EtfEditor {...common} funds={catalog.etf} selected={fund} onSelect={selectTarget} live={snapshot?.phase === 'open'} />
      case 'market':
        return (
          <>
            {targetSelect(catalog.market, market.symbol)}
            <RulePanel {...common} target={market} {...marketSource()} />
          </>
        )
      case 'index':
        return (
          <>
            {targetSelect(catalog.index, index.symbol)}
            <QuoteRules {...common} target={index} groups={indexes} quote={mainlandQuote(snapshot, index.symbol)} />
          </>
        )
      case 'stock':
        return stock && <StockRules {...changes} snapshot={snapshot} target={stock} />
      case 'anomaly':
        return (
          <>
            <SegmentedControl
              aria-label='异动范围'
              className='alert-scopes anomaly-scopes'
              options={anomalyScopes}
              value={anomalyScope}
              onChange={setAnomalyScope}
            />
            {anomalyScope === 'stock' && stock && (
              <StockAnomalyEditor target={stock} hidden={hidden} marketAnomalies={marketAnomalies} book={book} onChange={onChange} />
            )}
            {anomalyScope === 'all' && (
              <AnomalyPreferenceEditor
                hidden={hidden}
                onChange={onHiddenChange}
                marketAnomalies={marketAnomalies}
                onMarketAnomaliesChange={onMarketAnomaliesChange}
              />
            )}
            {anomalyScope === 'market' && <MarketVoiceEditor value={marketAnomalies} onChange={onMarketAnomaliesChange} />}
          </>
        )
    }
  }

  function cancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    const tips = event.currentTarget.querySelectorAll<HTMLElement>('.alert-help:not([data-dismissed]):is(:hover, :focus-within)')
    if (!tips.length) return
    event.preventDefault()
    tips.forEach(tip => {
      tip.dataset.dismissed = ''
    })
  }

  const controls = (
    <>
      <SegmentedControl className='alert-scopes' aria-label='报警范围' options={scopes} value={scope} onChange={setScope} />
      <button
        type='button'
        className='alert-batch-trigger'
        title={dialogs.batch}
        aria-label={dialogs.batch}
        aria-haspopup='dialog'
        onClick={() => setPanel('batch')}
      >
        <Icon>
          <path d='m3 6 1.5 1.5L8 4M12 6h9M3 12l1.5 1.5L8 10M12 12h9M3 18l1.5 1.5L8 16M12 18h9' />
        </Icon>
      </button>
      <button
        type='button'
        className='alert-history-trigger'
        title={dialogs.history}
        aria-label={dialogs.history}
        aria-haspopup='dialog'
        onClick={() => setPanel('history')}
      >
        <HistoryIcon />
      </button>
    </>
  )

  return (
    <SettingsDialog title={dialogs.alerts} onClose={onClose} onCancel={cancel} controls={controls}>
      {panel === 'batch' && (
        <AlertBatch
          {...nestedDialog}
          book={book}
          hidden={hidden}
          initialScope={activeScope}
          template={template}
          onTemplateChange={onTemplateChange}
          onOpenTarget={openTarget}
          onChange={onChange}
        />
      )}
      {panel === 'history' && <AlertHistory {...nestedDialog} entries={history} />}
      {activeScope === 'stock' && stockTarget()}
      {content()}
    </SettingsDialog>
  )
}

function StockRules({
  rules,
  onChange,
  snapshot,
  target,
}: Pick<Props, 'snapshot' | 'onChange'> & {
  rules: Rule[]
  target: SecurityRef
}) {
  const { quote, loading } = useQuoteView(snapshot?.trade_date, target.symbol, snapshot?.phase === 'open')
  return <QuoteRules {...{ target, rules, onChange, quote, loading }} date={snapshot?.trade_date} groups={stocks} />
}
