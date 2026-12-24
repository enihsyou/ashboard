import { Switch } from './Switch'
import { BreakoutEditor } from './BreakoutEditor'
import { marketTargets, type Target } from './target-catalog'
import { ruleKey, ruleSpecs, type Rule } from './alert-book'
import { windowMinutes } from './alert-constants'
import type { MarketView, PlottedQuote as Quote } from './market-sync'
import { useRef, useState } from 'react'
import type { previewRule } from './alert-engine'
import { AlertPlot, AlertSparkline } from './AlertPlot'
import {
  changeThreshold, draftError, initialFields, rulesForTarget, toggleDirection, toggleLink,
  type Field, type Fields, type Group, type Kind, type ThresholdRule,
} from './alert-rules'

type Source = {
  fundingTime?: string | null
  breadth?: MarketView['breadth']
  date?: string | null
  target: Target
  rules: Rule[]
  points: Parameters<typeof previewRule>[1]
  previousClose?: number | null
  price?: number
  loading?: boolean
}

type PanelProps = Source & {
  groups: Group[]
  resetKey?: string
  heading?: string
  initialGroup?: Group | 'breakout'
  initialMarketTarget?: 'funding' | 'breadth'
  onChange: (rules: Rule[]) => void
}

export function QuoteRules({ date, quote, ...props }: Omit<PanelProps, 'points'> & {
  quote?: Pick<Quote, 'price' | 'points' | 'previous_close'> | null
}) {
  return <RulePanel {...props} date={date} resetKey={props.target.symbol + date}
    price={quote?.price ?? quote?.points.at(-1)?.price} previousClose={quote?.previous_close}
    points={quote?.points.map(({ time, price, high, low, opening_price }) => ({ time, value: price, high, low, opening_price })) ?? []} />
}

export function RulePanel({ resetKey, initialGroup, ...props }: PanelProps) {
  // Switching symbols keeps the selected tab, but discards the previous symbol's draft.
  const [group, setGroup] = useState<Group | 'breakout'>(initialGroup ?? props.groups[0]!)
  return <RuleList key={resetKey} {...props} group={group} setGroup={setGroup} />
}

function RuleList({ groups, heading, group, setGroup, initialMarketTarget, onChange, ...source }: PanelProps & {
  group: Group | 'breakout'; setGroup: (next: Group | 'breakout') => void
}) {
  const { target, rules, points, previousClose } = source
  const [editingId, setEditingId] = useState<string>()
  const [marketTarget, setMarketTarget] = useState<typeof marketTargets[number]>(() =>
    marketTargets.find(item => item.symbol === initialMarketTarget) ?? marketTargets[0])
  const editor = useRef<HTMLDivElement>(null)
  const rows = rulesForTarget(rules, target.symbol, groups)
  const editing = rows.find(row => row.rule.id === editingId)?.rule
  const showRules = !(group === 'breakout' && target.kind === 'funding' && marketTarget.symbol === 'breadth')

  function select(next: Group | 'breakout', rule?: ThresholdRule) {
    setGroup(next)
    setEditingId(rule?.id)
    if (rule) editor.current?.scrollIntoView({ block: 'nearest' })
  }

  return <section aria-labelledby={heading && 'alert-stock-rules-title'}>
    {heading && <h3 className="alert-stock-rules-title" id="alert-stock-rules-title">{heading}</h3>}
    {target.kind !== 'etf' && <div className="alert-types">
      {groups.map(tab => <button key={tab.id} type="button" aria-pressed={group === tab}
        onClick={() => select(tab)}>{tab.title}</button>)}
      <button type="button" aria-pressed={group === 'breakout'} onClick={() => select('breakout')}>涨跌平</button>
    </div>}
    {group === 'breakout' ? target.kind === 'funding'
      ? <MarketBreakout {...source} selected={marketTarget} onSelect={setMarketTarget} onChange={onChange} />
      : <BreakoutEditor {...source} unit={groups[0]!.unit} onChange={onChange} /> :
    <div ref={editor} className="alert-editor">
      <RuleEditor key={editing?.id ?? group.id} {...source} group={group} editing={editing}
        onCancel={() => setEditingId(undefined)}
        onSave={next => {
          onChange([...rules.filter(rule => rule.id !== editing?.id), ...next])
          setEditingId(undefined)
        }} />
    </div>}
    {showRules && <ul>
      {rows.map(({ rule, group: tab }) => {
        const period = tab.windowed ? '近 ' + rule.minutes + ' 分钟' : ''
        const label = ruleSpecs[rule.kind].label + ' ' + rule.threshold + ' ' + tab.unit
        return <li key={rule.id} className="alert-rule" data-enabled={rule.enabled}>
          <button className="alert-card" aria-label={'编辑 ' + period + label} onClick={() => select(tab, rule)}>
            <AlertSparkline rule={rule} group={tab} points={points} previousClose={previousClose} />
            <span>{period && <small>{period}</small>}<strong>{label}</strong></span>
          </button>
          <button className="alert-remove" aria-label={'删除 ' + label}
            onClick={() => onChange(rules.filter(item => item.id !== rule.id))}>删除</button>
          <Switch aria-label={period + label} checked={rule.enabled}
            onChange={() => onChange(rules.map(item => item.id === rule.id ? { ...rule, enabled: !rule.enabled } : item))} />
        </li>
      })}
    </ul>}
  </section>
}

function Thresholds({ fields, group, value, onChange }: {
  fields: Fields; group: Group; value: (input: Field) => string; onChange: (next: Fields) => void
}) {
  function threshold(input: Field) {
    return <span className="alert-number">
      <input type="number" aria-label={ruleSpecs[input.kind].label} min={10 ** -(group.decimals ?? 2)} step={10 ** -(group.decimals ?? 2)} required
        disabled={!input.active} value={value(input)}
        onChange={event => onChange(changeThreshold(fields, input.kind, event.target.value))} />
      {group.unit}
    </span>
  }

  if (fields.mode === 'single') {
    const [input] = fields.inputs
    return <>
      {group.kinds.length === 1 ? <span>{group.title}</span> :
        <div className="alert-direction" role="radiogroup" aria-label="报警方向">
          {group.kinds.map(kind => <label key={kind}>
            <input type="radio" name="direction" checked={input.kind === kind}
              onChange={() => onChange(changeThreshold(fields, kind, value(input)))} />
            {ruleSpecs[kind].label}
          </label>)}
        </div>}
      {threshold(input)}
    </>
  }

  const { linked, inputs } = fields
  return <div className="alert-pair" data-group={group.id}>
    {inputs.map(input => <div key={input.kind} className="alert-threshold">
      <button type="button" aria-pressed={input.active} title={(input.active ? '停用' : '启用') + ruleSpecs[input.kind].label}
        onClick={() => onChange(toggleDirection(fields, input.kind))}>
        <i className="alert-check" aria-hidden="true" />
        {ruleSpecs[input.kind].label}
      </button>
      {threshold(input)}
    </div>)}
    <button type="button" className="alert-link" aria-label="联动涨跌幅" aria-pressed={linked}
      title={linked ? '取消联动' : '联动涨跌幅'} onClick={() => onChange(toggleLink(fields))}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        {linked ? <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
          : <path d="M15 7l2-2a4 4 0 0 1 6 6l-2 2M9 17l-2 2a4 4 0 0 1-6-6l2-2M4 4l16 16" transform="translate(1 1) scale(.9)" />}
      </svg>
    </button>
  </div>
}

function RuleEditor({ target, group, editing, rules, points, loading, previousClose, price, onSave, onCancel }: Source & {
  group: Group
  editing?: ThresholdRule
  onSave: (next: ThresholdRule[]) => void
  onCancel: () => void
}) {
  const [minutes, setMinutes] = useState(String(editing?.minutes ?? windowMinutes.initial))
  const [fields, setFields] = useState(() => initialFields(group, editing))
  const fallback = group.initial(price)
  const value = (input: Field) => input.text ?? fallback
  const draft: ThresholdRule[] = fields.inputs.filter(input => input.active).map(input => ({
    target,
    id: editing?.id ?? 'draft-' + input.kind, kind: input.kind, threshold: Number(value(input)),
    minutes: Number(minutes), enabled: editing?.enabled ?? true,
  }))
  const duplicate = draft.some(next => rules.some(rule => rule.id !== editing?.id &&
    ruleKey(rule) === ruleKey(next)))
  const error = draftError(group, draft)
  const message = loading ? '正在加载分时图…' : error
  const addLabel = draft.length > 1 ? '＋ 添加两条规则' : '＋ 添加规则'
  function drag(kind: Kind, threshold: number) {
    setFields(changeThreshold(fields, kind, threshold.toFixed(group.decimals ?? 2)))
  }

  return <form onSubmit={event => {
    event.preventDefault()
    if (error || duplicate) return
    onSave(draft.map(rule => ({ ...rule, id: editing?.id ?? Date.now() + '-' + rule.kind })))
  }}>
    <div className="alert-fields">
      {group.windowed && <label className="alert-window">近<input type="number" aria-label="时间窗口（分钟）" required
        min={windowMinutes.min} max={windowMinutes.max} value={minutes} onChange={event => setMinutes(event.target.value)} />分钟</label>}
      <Thresholds fields={fields} group={group} value={value} onChange={setFields} />
    </div>
    {message ? <div className="alert-plot"><div className="alert-plot-area"><small>{message}</small></div></div>
      : <AlertPlot rules={draft} group={group} points={points} previousClose={previousClose} onDrag={drag} />}
    <div className="alert-actions">
      {editing && <button type="button" onClick={onCancel}>取消</button>}
      <button className="alert-save" disabled={!!error || duplicate}>
        {duplicate ? '已添加' : editing ? '保存修改' : addLabel}
      </button>
    </div>
  </form>
}

function MarketBreakout({ breadth, fundingTime, points, price, selected, onSelect, ...props }: Source & Pick<PanelProps, 'onChange'> & {
  selected: typeof marketTargets[number]
  onSelect: (next: typeof marketTargets[number]) => void
}) {
  const target = selected.symbol
  const funding = target === 'funding'
  const activeTotal = breadth?.up != null && breadth?.down != null ? breadth.up + breadth.down : undefined
  const flipLevel = funding ? 0 : activeTotal != null ? Math.round(activeTotal / 2) : undefined
  return <>
    <div className="alert-types">
      {marketTargets.map(item => <button key={item.symbol} type="button" aria-pressed={selected === item}
        onClick={() => onSelect(item)}>{item.name}</button>)}
    </div>
    <BreakoutEditor {...props} key={target} target={selected} flipLevel={flipLevel}
      unit={funding ? '亿' : '家'}
      price={funding ? price : breadth?.up ?? undefined}
      asOf={funding ? fundingTime : breadth?.feed.as_of}
      intraday={funding ? points : breadth?.points.map(point => ({ time: point.time, value: point.up })) ?? []}
      counterpart={funding || !breadth ? undefined : {
        current: breadth.down ?? undefined,
        flat: breadth.flat,
        intraday: breadth.points.map(point => ({ time: point.time, value: point.down })),
      }} />
  </>
}
