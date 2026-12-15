import { useId, useRef, useState } from 'react'
import { mainlandIndexes, shanghai } from './index-catalog'
import { useJson } from './use-json'
import { availableTypes } from './anomaly-types'
import { AnomalyTypeDialog } from './panels/anomaly-filter'
import { AlertHistory } from './AlertHistory'
import type { AlertEntry } from './alert-history'
import { EtfEditor } from './EtfEditor'
import type { EtfData } from './etf'
import { AlertPlot } from './AlertPlot'
import { AlertStockPicker } from './AlertStockPicker'
import type { Rule } from './alert-engine'
import type { MarketSnapshot, Quote } from './contract'
import type { WatchStock } from './stock-catalog'
import { SettingsDialog } from './SettingsDialog'

const scopes = ['大盘', '指数', '个股', 'ETF'] as const
type Scope = typeof scopes[number]

const groups = {
  price: ['above', 'below'],
  daily: ['gain', 'loss'],
  speed: ['rise', 'fall'],
  flow: ['flow'],
} as const
type Group = keyof typeof groups
type Kind = typeof groups[Group][number]
const labels = {
  above: '上穿', below: '下穿', gain: '当日涨幅', loss: '当日跌幅',
  rise: '涨幅', fall: '跌幅', flow: '净流入速度',
}
const titles = { price: '价格穿越', daily: '当日涨跌幅', speed: '涨跌速' }

function groupOf(kind: Rule['kind']): Group {
  if (kind === 'above' || kind === 'below') return 'price'
  if (kind === 'gain' || kind === 'loss') return 'daily'
  return kind === 'flow' ? 'flow' : 'speed'
}

function unit(group: Group, market: boolean) {
  if (group === 'price') return market ? '点' : '元'
  return group === 'flow' ? '亿/分钟' : '%'
}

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
  const stockAlertId = useId()
  const [showTypes, setShowTypes] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [scope, setScope] = useState<Scope>(initialSymbol === '*' ? '大盘' : '个股')
  const [group, setGroup] = useState<Group>(scope === '大盘' ? 'flow' : 'price')
  const [index, setIndex] = useState(shanghai.symbol)
  const [stock, setStock] = useState(initialSymbol === '*' ? watchlist[0]?.symbol : initialSymbol)
  const symbol = scope === '大盘' ? '*' : scope === '指数' ? index : stock
  const anomaly = rules.find(rule => rule.kind === 'anomaly' && rule.symbol === stock)
  const target = watchlist.find(item => item.symbol === stock)
  const enabled = anomaly?.enabled ?? true
  const excluded = anomaly?.excludedTypes ?? []
  const { count, total } = availableTypes(hidden, excluded)
  function updateAnomaly(symbol: string, enabled: boolean, excludedTypes: string[]) {
    const remaining = rules.filter(rule => rule !== anomaly)
    if (!enabled || excludedTypes.length) {
      remaining.push({
        id: anomaly?.id ?? 'anomaly-' + symbol, symbol, kind: 'anomaly', enabled, excludedTypes, threshold: 0, minutes: 1,
      })
    }
    onChange(remaining)
  }
  const options = (scope === '指数' ? mainlandIndexes : watchlist).map(item => ({
    ...item, count: rules.filter(rule => rule.symbol === item.symbol && rule.kind !== 'anomaly').length,
  }))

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
          {scopes.map(next => <button key={next} aria-pressed={scope === next} onClick={() => {
            if (next === scope) return
            setScope(next)
            setGroup(next === '大盘' ? 'flow' : 'price')
          }}>{next}</button>)}
        </div>
        <button type="button" className="alert-history-trigger" title="报警历史" aria-label="报警历史"
          aria-haspopup="dialog" onClick={() => setShowHistory(true)}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 4v5h5M3.5 9a9 9 0 1 1 .6 7M12 7v5l3.5 2" />
          </svg>
        </button>
      </>}>
      {showTypes && target && <AnomalyTypeDialog stock={target} disabled={hidden} hidden={excluded}
        onChange={types => updateAnomaly(target.symbol, enabled, types)} onClose={() => setShowTypes(false)} />}
      {showHistory && <AlertHistory entries={history} onClose={() => setShowHistory(false)} />}
      {scope === 'ETF' ? <EtfEditor data={etfs} date={snapshot?.trade_date} rules={rules} onChange={onChange} /> : symbol ? <>
        {scope !== '大盘' && <div className="alert-target">
          {scope === '指数' ? <select value={symbol} aria-label="监控对象" onChange={event => setIndex(event.target.value)}>
            {options.map(({ symbol, name, count }) => <option key={symbol} value={symbol}>
              {name}{count ? ' (' + count + ')' : ''}
            </option>)}
          </select> : <AlertStockPicker value={symbol} options={options} onChange={setStock} />}
        </div>}
        {scope === '个股' && <div className="alert-anomaly">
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
            onChange={event => updateAnomaly(symbol, event.target.checked, excluded)} />
        </div>}
        <RulePanel key={symbol + snapshot?.trade_date} {...{ group, setGroup, scope, symbol, snapshot, rules, onChange }} />
      </> : <p>请先添加自选股</p>}
    </SettingsDialog>
  )
}

type PanelProps = Pick<Props, 'snapshot' | 'rules' | 'onChange'> & {
  symbol: string
  scope: Scope
  group: Group
  setGroup: (group: Group) => void
}

function RulePanel({ group, setGroup, scope, symbol, snapshot, rules, onChange }: PanelProps) {
  const market = scope !== '个股'
  const [editing, setEditing] = useState<Rule>()
  const date = snapshot?.trade_date
  const { data: stock } = useJson<Quote>(!market && date ? `/api/alert-preview/${date}/${symbol}` : undefined)
  const quote = scope === '指数' ? snapshot?.indexes.find(item => item.symbol === symbol) : stock
  const points = scope === '大盘'
    ? snapshot?.funding.points.map(({ time, main_net }) => ({ time, value: main_net })) ?? []
    : quote?.points.map(({ time, price, opening_price }) => ({ time, value: price, opening_price })) ?? []
  const visible = rules.filter(rule => rule.kind !== 'etf').filter(rule => rule.kind !== 'anomaly' && rule.symbol === symbol)
  const editor = useRef<HTMLDivElement>(null)

  return <section aria-labelledby={market ? undefined : 'alert-stock-rules-title'}>
    {!market && <h3 className="alert-stock-rules-title" id="alert-stock-rules-title">自定义报警规则</h3>}
    {scope !== '大盘' && <div className="alert-types">
      {(Object.keys(titles) as (keyof typeof titles)[]).map(key =>
        <button key={key} aria-pressed={group === key} onClick={() => {
          setEditing(undefined)
          setGroup(key)
        }}>{key === 'price' && market ? '点位穿越' : titles[key]}</button>)}
    </div>}
    <div ref={editor} className="alert-editor">
      <RuleEditor key={editing?.id ?? group} {...{ market, group, editing, rules, symbol, points }}
        loading={!market && !!date && stock === undefined}
        previousClose={quote?.previous_close} price={quote?.price ?? points.at(-1)?.value}
        onCancel={() => setEditing(undefined)}
        onSave={next => {
          onChange([...rules.filter(rule => rule.id !== editing?.id), ...next])
          setEditing(undefined)
        }} />
    </div>
    <ul>
      {visible.map(rule => {
        const type = groupOf(rule.kind)
        const period = type === 'speed' || type === 'flow' ? '近 ' + rule.minutes + ' 分钟' : ''
        const label = labels[rule.kind as Kind] + ' ' + rule.threshold + ' ' + unit(type, market)
        return <li key={rule.id} className="alert-rule" data-enabled={rule.enabled}>
          <button className="alert-card" aria-label={'编辑 ' + period + label} onClick={() => {
            setEditing(rule)
            setGroup(type)
            editor.current?.scrollIntoView({ block: 'nearest' })
          }}>
            <AlertPlot compact rules={[rule]} points={points} previousClose={quote?.previous_close} />
            <span>{period && <small>{period}</small>}<strong>{label}</strong></span>
          </button>
          <button className="alert-remove" aria-label={'删除 ' + label} onClick={() => {
            if (editing?.id === rule.id) setEditing(undefined)
            onChange(rules.filter(item => item !== rule))
          }}>删除</button>
          <input type="checkbox" role="switch" aria-label={period + label} checked={rule.enabled}
            onChange={() => onChange(rules.map(item => item === rule ? { ...rule, enabled: !rule.enabled } : item))} />
        </li>
      })}
    </ul>
  </section>
}

function RuleEditor({ market, symbol, group, editing, rules, points, loading, previousClose, price, onSave, onCancel }: {
  market: boolean
  symbol: string
  group: Group
  editing?: Rule
  rules: Rule[]
  points: { time: string; value: number }[]
  loading: boolean
  previousClose?: number | null
  price?: number
  onSave: (next: Rule[]) => void
  onCancel: () => void
}) {
  const windowed = group === 'speed' || group === 'flow'
  const dual = !editing && (group === 'speed' || group === 'daily')
  const [minutes, setMinutes] = useState(String(editing?.minutes ?? 5))
  const [linked, setLinked] = useState(dual)
  const [values, setValues] = useState<Partial<Record<Kind, string>>>(editing ? { [editing.kind]: String(editing.threshold) } : {})
  const [selected, setSelected] = useState<readonly Kind[]>(editing ? [editing.kind as Kind] : dual ? groups[group] : [groups[group][0]])
  function value(kind: Kind) {
    return values[kind] ?? (group === 'price' ? price?.toFixed(2) ?? '' : '1')
  }
  function linkedValues(text: string) {
    return Object.fromEntries(groups[group].map(key => [key, text]))
  }
  function update(kind: Kind, text: string) {
    setValues(previous => linked ? linkedValues(text) : { ...previous, [kind]: text })
  }

  const enabled = rules.find(rule => rule.id === editing?.id)?.enabled ?? true
  const draft: Rule[] = selected.map(kind => ({
    id: editing?.id ?? 'draft-' + kind, kind, symbol, threshold: Number(value(kind)), minutes: Number(minutes),
    enabled,
  }))
  const duplicate = draft.some(next => rules.some(rule => rule.id !== editing?.id &&
    rule.symbol === symbol && rule.kind === next.kind && rule.threshold === next.threshold &&
    (!windowed || rule.minutes === next.minutes)))
  const valid = draft.length > 0 && draft.every(rule => rule.threshold > 0) &&
    (!windowed || (Number.isInteger(+minutes) && +minutes >= 1 && +minutes <= 60))

  const direction = selected[0] ?? groups[group][0]
  function threshold(kind: Kind) {
    return <span className="alert-number">
      <input type="number" aria-label={labels[kind]} min="0.01" step="0.01" required
        disabled={!selected.includes(kind)} value={value(kind)} onChange={event => update(kind, event.target.value)} />
      {unit(group, market)}
    </span>
  }

  return <form onSubmit={event => {
    event.preventDefault()
    if (!valid || duplicate) return
    onSave(draft.map(rule => ({ ...rule, id: editing?.id ?? Date.now() + '-' + rule.kind })))
  }}>
    <div className="alert-fields">
      {windowed && <label className="alert-window">近<input type="number" aria-label="时间窗口（分钟）" required
        min="1" max="60" value={minutes} onChange={event => setMinutes(event.target.value)} />分钟</label>}
      {dual ? <div className="alert-pair" data-group={group}>
        {groups[group].map(kind => {
          const active = selected.includes(kind)
          return <div key={kind} className="alert-threshold">
            <button type="button" aria-pressed={active} title={(active ? '停用' : '启用') + labels[kind]}
              onClick={() => setSelected(active ? selected.filter(key => key !== kind) : [...selected, kind])}>
              {labels[kind]}
            </button>
            {threshold(kind)}
          </div>
        })}
        <button type="button" className="alert-link" aria-label="联动涨跌幅" aria-pressed={linked}
          title={linked ? '取消联动' : '联动涨跌幅'} onClick={() => {
            if (!linked) setValues(linkedValues(value(direction)))
            setLinked(!linked)
          }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            {linked ? <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
              : <path d="M15 7l2-2a4 4 0 0 1 6 6l-2 2M9 17l-2 2a4 4 0 0 1-6-6l2-2M4 4l16 16" transform="translate(1 1) scale(.9)" />}
          </svg>
        </button>
      </div> : <>
        {group === 'flow' ? <span>{labels.flow}</span> :
          <div className="alert-direction" role="radiogroup" aria-label="报警方向">
            {groups[group].map(kind => <label key={kind}>
              <input type="radio" name="direction" checked={direction === kind} onChange={() => {
                setValues({ [kind]: value(direction) })
                setSelected([kind])
              }} />
              {labels[kind]}
            </label>)}
          </div>}
        {threshold(direction)}
      </>}
    </div>
    {valid && !loading ? <AlertPlot rules={draft} points={points} previousClose={previousClose}
      onDrag={(kind, threshold) => update(kind as Kind, threshold.toFixed(2))} />
      : <div className="alert-plot"><div className="alert-plot-area"><small>
        {loading ? '正在加载分时图…' : !selected.length ? '请选择报警方向' : group === 'price' ? '请输入穿越阈值' : '请填写有效的报警条件'}
      </small></div></div>}
    <div className="alert-actions">
      {editing && <button type="button" onClick={onCancel}>取消</button>}
      <button className="alert-save" disabled={!valid || duplicate}>
        {duplicate ? '已添加' : editing ? '保存修改' : draft.length > 1 ? '＋ 添加两条规则' : '＋ 添加规则'}
      </button>
    </div>
  </form>
}
