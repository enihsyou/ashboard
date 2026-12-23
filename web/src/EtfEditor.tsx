import { OverlayScrollbar } from './OverlayScrollbar'
import { useEffect, useId, useMemo, useRef, useState, type Ref } from 'react'
import { volumeReferenceDays, windowMinutes } from './alert-constants'
import { isRule, ruleSpecs, type EtfRule, type Rule } from './alert-book'
import { addPresets, analyzeEtf, etfRule, etfSuggestions, etfCatalog, type EtfAnalysis, type EtfData } from './etf'
import type { WatchStock } from './stock-catalog'
import { seriesUrl } from './intraday'
import { useJson } from './use-json'
import { SeriesPlot } from './charts/SeriesPlot'
import { formatAmount } from './charts/geometry'
import { quoteGroups, type Group } from './alert-rules'
import { BreakoutEditor } from './BreakoutEditor'
import { QuoteRules } from './RulePanel'
import { useQuoteView } from './use-quote-view'

const groups = quoteGroups('etf')

type Props = {
  live: boolean
  rules: Rule[]
  date?: string | null
  onChange: (rules: Rule[]) => void
}

export function EtfEditor({ configured, funds, initialFund, live, rules, onChange, analysis, date }: Props & {
  analysis: EtfAnalysis
  configured: EtfRule[]
  funds: WatchStock[]
  initialFund?: WatchStock
}) {
  const editor = useRef<HTMLFormElement>(null)
  const { data: catalog } = useJson<WatchStock[]>('/api/catalog?kind=etf')
  const [group, setGroup] = useState<Group | 'breakout' | undefined>(groups[0])
  const targets = new Map(funds.map(item => [item.symbol, item]))
  const [selected, select] = useState<WatchStock | undefined>(initialFund ?? configured[0]?.target ?? targets.values().next().value)
  const [query, search] = useState('')
  const [focused, setFocused] = useState(false)
  const [highlighted, setHighlighted] = useState(-1)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const saved = configured.find(rule => rule.target.symbol === selected?.symbol)
  const selectedRule = useMemo(() => saved ?? (selected && etfRule(selected.symbol, selected.name)), [saved, selected])
  const rows = useMemo(() => etfCatalog(catalog), [catalog])
  const { existing, choices } = etfSuggestions(rows, group ? [] : configured, focused ? query : '')
  const active = existing ? 0 : highlighted
  const open = choices.length > 0
  const missing = addPresets(rules)

  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [active])

  function updateQuery(text: string) {
    search(text)
    setHighlighted(-1)
  }

  function choose(stock: WatchStock) {
    select(stock)
    updateQuery('')
    requestAnimationFrame(() => {
      editor.current?.focus({ preventScroll: true })
      editor.current?.scrollIntoView({ block: 'nearest' })
    })
  }

  return <>
    <div className="alert-types">
      {groups.map(tab => <button key={tab.id} aria-pressed={group === tab}
        onClick={() => setGroup(tab)}>{tab.title}</button>)}
      <button aria-pressed={group === 'breakout'} onClick={() => setGroup('breakout')}>涨跌平</button>
      <button aria-pressed={!group} onClick={() => setGroup(undefined)}>{ruleSpecs.etf.label}</button>
    </div>
    <div className="alert-target etf-picker">
      <div className="alert-stock-picker">
        <input role="combobox" autoComplete="off" value={query} placeholder="代码或名称" aria-label="搜索 ETF"
          aria-autocomplete="list" aria-expanded={open} aria-controls={open ? id : undefined}
          aria-activedescendant={choices[active] ? id + '-' + active : undefined}
          onChange={event => updateQuery(event.target.value)} onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false)
            setHighlighted(-1)
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.key === 'Escape' && query) {
              event.preventDefault()
              event.stopPropagation()
              updateQuery('')
            } else if (open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault()
              setHighlighted(event.key === 'ArrowDown' ? Math.min(active + 1, choices.length - 1)
                : active < 0 ? choices.length - 1 : Math.max(0, active - 1))
            } else if (event.key === 'Enter' && choices[active]) {
              event.preventDefault()
              choose(choices[active])
            }
          }} />
        {open && <div className="alert-stock-picker-list" id={id} role="listbox" aria-label="匹配的 ETF" ref={list}
          onMouseDown={event => event.preventDefault()}>
          {choices.map((stock, index) => <div key={stock.symbol} role="option" id={id + '-' + index}
            aria-selected={active === index} data-active={active === index}
            onPointerMove={() => setHighlighted(index)} onClick={() => choose(stock)}>
            <span>{stock.name}</span><span className="alert-stock-picker-code">{stock.symbol.slice(2)}</span>
            {existing && <small>已添加</small>}
          </div>)}
          <OverlayScrollbar />
        </div>}
      </div>
      {!group && <button className="alert-save" disabled={missing.length === rules.length}
        onClick={() => onChange(missing)}>{missing.length === rules.length ? '主力宽基已添加' : '一键添加主力宽基'}</button>}
    </div>
    {catalog === null && <small>ETF 名录暂不可用</small>}
    {focused && query.trim() && catalog && !open && <small role="status">没有匹配的未添加 ETF</small>}
    {group ? <>
      <div className="alert-target">
        <select aria-label="监控 ETF" value={selected?.symbol ?? ''} onChange={event => select(targets.get(event.target.value))}>
          {!selected && <option value="">请搜索并选择 ETF</option>}
          {selected && !targets.has(selected.symbol) && <option value={selected.symbol}>{selected.name} {selected.symbol.slice(2)}</option>}
          {[...targets.values()].map(({ symbol, name }) => <option key={symbol} value={symbol}>
            {name} {symbol.slice(2)} ({rules.filter(r => r.target.symbol === symbol && ruleSpecs[r.kind].editor === (group === 'breakout' ? group : group.id)).length})
          </option>)}
        </select>
      </div>
      {selected && <EtfQuoteRules key={selected.symbol + date} target={selected} group={group} date={date}
        live={live} rules={rules} onChange={onChange} />}
    </> : <>
      {selectedRule && <EtfForm ref={editor} key={selectedRule.target.symbol + saved?.id} date={date} analysis={analysis}
        saved={saved} rule={selectedRule}
        onSave={next => onChange(saved ? rules.map(rule => rule === saved ? next : rule) : [...rules, next])} />}
      <ul className="etf-rules">{configured.map(rule => <li className="alert-rule" key={rule.id}>
        <button className="alert-card" aria-pressed={selected?.symbol === rule.target.symbol} onClick={() => choose(rule.target)}>
          <strong title={rule.target.name}>{rule.target.name}</strong>
          <span className="alert-stock-picker-code">{rule.target.symbol.slice(2)}</span>
          <small>{rule.minutes} 分钟 · {rule.multiplier} 倍 · 每分钟 &gt; {rule.threshold} 亿</small>
        </button>
        <button className="alert-remove" aria-label={'删除 ' + rule.target.name + ' ' + rule.target.symbol.slice(2)} onClick={() => {
          if (saved === rule) select(undefined)
          onChange(rules.filter(item => item !== rule))
        }}>删除</button>
      </li>)}</ul>
    </>}
  </>
}

function EtfQuoteRules({ target, group, date, live, rules, onChange }: Props & { target: WatchStock; group: Group | 'breakout' }) {
  const { symbol } = target
  const { quote, loading } = useQuoteView(date, symbol, live)
  if (group === 'breakout') return <BreakoutEditor key={symbol} target={target}
    price={quote?.price ?? undefined} previousClose={quote?.previous_close} points={quote?.points} {...{ date, rules, onChange }} />
  return <QuoteRules key={group.id} target={target} groups={[group]}
    {...{ rules, date, loading, quote, onChange }} />
}

function EtfForm({ ref, date, analysis, saved, rule, onSave }: Pick<Props, 'date'> & {
  analysis: EtfAnalysis
  ref: Ref<HTMLFormElement>
  saved?: EtfRule
  rule: EtfRule
  onSave: (next: EtfRule) => void
}) {
  const [minutes, setMinutes] = useState(String(rule.minutes))
  const [multiple, setMultiple] = useState(String(rule.multiplier))
  const [floor, setFloor] = useState(String(rule.threshold))
  const draft = useMemo(() => ({ ...rule, minutes: +minutes, threshold: +floor, multiplier: +multiple }),
    [rule, minutes, floor, multiple])
  const valid = isRule(draft)
  const { symbol } = rule.target
  const current = analysis.bySymbol.get(symbol)
  const { data: preview } = useJson<EtfData>(date && !current ? seriesUrl(date, [symbol]) : undefined)
  const day = current?.data ?? preview?.[symbol]
  const plot = useMemo(() => {
    if (!valid || !day) return
    if (current && current.rule.minutes === draft.minutes && current.rule.threshold === draft.threshold &&
      current.rule.multiplier === draft.multiplier) return current
    return analyzeEtf(draft, day)
  }, [current, day, draft, valid])
  return <form ref={ref} tabIndex={-1} aria-label={rule.target.name + '放量规则'} className="alert-editor" onSubmit={event => {
    event.preventDefault()
    if (valid) onSave(draft)
  }}>
    <strong>{rule.target.name} {rule.target.symbol.slice(2)}</strong>
    <div className="alert-fields">
      <label className="alert-window">近<input type="number" min={windowMinutes.min} max={windowMinutes.max} required
        value={minutes} onChange={event => setMinutes(event.target.value)} />分钟</label>
      <label className="alert-number">{volumeReferenceDays} 日同期均额<input type="number" step="any" min="0" required
        value={multiple} onChange={event => setMultiple(event.target.value)} />倍</label>
      <label className="alert-number">每分钟 &gt;<input type="number" step="any" min="0" required
        value={floor} onChange={event => setFloor(event.target.value)} />亿</label>
    </div>
    <div className="etf-plot">
      {day && plot?.windows.length ? <SeriesPlot preset="full" label="ETF 放量预览" session="mainland" points={plot.windows}
        format={formatAmount} reference={0} bands={plot.bands}
        detail={point => [{ name: '单分钟最低', value: formatAmount(point.minimum) }]}
        series={[{ label: '滚动成交额', color: 'accent', value: point => point.amount, showExtrema: true },
          { label: '同期倍数线', color: 'amber', value: point => point.threshold, dashed: true }]} />
        : <small>{!valid ? '请填写有效条件' : !day ? preview === undefined && date ? '正在加载分时…' : '暂无分时数据'
          : !day.means.length ? `不足 ${volumeReferenceDays} 个完整交易日，暂不报警` : '等待首分钟成交数据'}</small>}
    </div>
    <div className="alert-actions">
      <small className="etf-legend">滚动成交额&emsp;<span>┄ 同期倍数线</span>&emsp;{plot?.episodes.length ?? 0} 段放量</small>
      <button className="alert-save" disabled={!valid}>{saved ? '保存修改' : '＋ 添加规则'}</button>
    </div>
  </form>
}
