import { useEffect, useRef, useState } from 'react'
import type { Rule } from './alert-engine'
import type { WatchStock } from './stock-catalog'
import './styles/alert-dialog.css'

const indexes = [
  { symbol: 'sh000001', name: '上证指数' },
  { symbol: 'sz399001', name: '深证成指' },
  { symbol: 'sz399006', name: '创业板指' },
  { symbol: 'sh000688', name: '科创50' },
]
const conditions = {
  move: '涨跌幅度达到',
  flow: '平均变化速度达到',
  gain: '当日涨幅达到',
  loss: '当日跌幅达到',
  above: '股价上穿',
  below: '股价下穿',
  anomaly: '个股异动',
}

function unit(kind: Rule['kind']) {
  if (kind === 'flow') return '亿/分钟'
  if (kind === 'above' || kind === 'below') return '元'
  return '%'
}

function describe(rule: Rule) {
  if (rule.kind === 'anomaly') return '个股异动'
  const period = rule.kind === 'move' || rule.kind === 'flow' ? `近 ${rule.minutes} 分钟` : ''
  return `${period}${conditions[rule.kind]} ${rule.threshold} ${unit(rule.kind)}`
}

type Props = {
  rules: Rule[]
  watchlist: WatchStock[]
  initialSymbol?: string
  onChange: (rules: Rule[]) => void
  onClose: () => void
}

export function AlertDialog({ rules, watchlist, initialSymbol, onChange, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [scope, setScope] = useState(initialSymbol ?? '*')
  const [market, setMarket] = useState(scope === '*')
  const [editing, setEditing] = useState<Rule>()
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  const global = rules.find(rule => rule.kind === 'anomaly' && rule.symbol === '*')
  const override = rules.find(rule => rule.kind === 'anomaly' && rule.symbol === scope)
  const anomaly: Rule = override ?? {
    id: `anomaly-${scope}`, symbol: scope, kind: 'anomaly',
    enabled: global?.enabled ?? false, threshold: 0, minutes: 1,
  }
  const visible = rules.filter(rule => {
    const marketRule = rule.kind === 'flow' || indexes.some(index => index.symbol === rule.symbol)
    return market ? marketRule : !marketRule && rule !== override && (scope === '*' || rule.symbol === scope)
  })
  const names = new Map([...indexes, ...watchlist].map(({ symbol, name }) => [symbol, name]))
  names.set('*', '主力净流入')

  function save(rule: Rule) {
    const exists = rules.some(item => item.id === rule.id)
    onChange(exists ? rules.map(item => item.id === rule.id ? rule : item) : [...rules, rule])
  }

  function remove(rule: Rule) {
    if (editing?.id === rule.id) setEditing(undefined)
    onChange(rules.filter(item => item.id !== rule.id))
  }

  return (
    <dialog className="alert-dialog" ref={dialog} aria-labelledby="alert-title" onCancel={onClose}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <div>
        <header>
          <h2 id="alert-title">配置报警</h2>
          <div className="alert-scopes" role="group" aria-label="报警范围">
            {['大盘', '个股'].map((label, i) =>
              <button key={label} aria-pressed={market === (i === 0)} onClick={() => {
                setMarket(i === 0)
                setEditing(undefined)
              }}>{label}</button>)}
          </div>
          <button className="alert-close" aria-label="关闭报警设置" onClick={onClose}>×</button>
        </header>
        <div className="alert-body">
          {!market && <div className="alert-rule">
            <select value={scope} aria-label="筛选自选股" onChange={event => {
              setScope(event.target.value)
              setEditing(undefined)
            }}>
              <option value="*">全部自选股</option>
              {watchlist.map(stock => <option key={stock.symbol} value={stock.symbol}>{stock.name} · {stock.symbol.slice(2)}</option>)}
            </select>
            <strong>{scope === '*' ? '自选股异动' : '个股异动'}</strong>
            {scope !== '*' && (override
              ? <button onClick={() => remove(override)}>恢复默认</button>
              : <small>跟随自选股设置</small>)}
            <input type="checkbox" role="switch" aria-label={scope === '*' ? '自选股异动' : '个股异动'}
              checked={anomaly.enabled} onChange={() => save({ ...anomaly, enabled: !anomaly.enabled })} />
          </div>}
          {!market && !watchlist.length ? <p>请先添加自选股</p> :
          <RuleEditor market={market} key={editing?.id ?? (market ? 'market' : scope)} watchlist={watchlist} scope={scope} editing={editing}
            onCancel={() => setEditing(undefined)} onSave={rule => {
              save(rule)
              setEditing(undefined)
            }} rules={rules} />}
          <ul>
            {visible.map(rule => {
              const name = names.get(rule.symbol) ?? rule.symbol
              const label = `${name} ${describe(rule)}`
              return (
                <li key={rule.id} className="alert-rule" data-enabled={rule.enabled}>
                  <div><strong>{name}</strong><span>{describe(rule)}</span></div>
                  {rule.kind !== 'anomaly' &&
                    <button aria-label={`编辑 ${label}`} onClick={() => setEditing(rule)}>编辑</button>}
                  <button className="alert-remove" aria-label={`${rule.kind === 'anomaly' ? '恢复默认' : '删除'} ${label}`} onClick={() => remove(rule)}>
                    {rule.kind === 'anomaly' ? '恢复默认' : '删除'}
                  </button>
                  <input type="checkbox" role="switch" aria-label={label} checked={rule.enabled}
                    onChange={() => save({ ...rule, enabled: !rule.enabled })} />
                </li>
              )
            })}
          </ul>
        </div>
      </div>
    </dialog>
  )
}

function RuleEditor({ market, watchlist, scope, editing, rules, onSave, onCancel }: {
  watchlist: WatchStock[]
  scope: string
  market: boolean
  editing?: Rule
  rules: Rule[]
  onSave: (rule: Rule) => void
  onCancel: () => void
}) {
  const target = market ? 'sh000001' : scope === '*' ? watchlist[0]!.symbol : scope
  const [symbol, setSymbol] = useState(editing?.symbol ?? target)
  const [kind, setKind] = useState<Rule['kind']>(editing?.kind ?? 'move')
  const [minutes, setMinutes] = useState(String(editing?.minutes ?? 5))
  const [threshold, setThreshold] = useState(String(editing?.threshold ?? 1))
  const windowed = kind === 'move' || kind === 'flow'
  const duplicate = rules.some(rule => rule.id !== editing?.id && rule.kind === kind &&
    rule.symbol === symbol && rule.threshold === Number(threshold) && (!windowed || rule.minutes === Number(minutes)))

  return (
    <form className="alert-editor" onSubmit={event => {
      event.preventDefault()
      if (duplicate) return
      onSave({ id: editing?.id ?? String(Date.now()), symbol, kind, minutes: Number(minutes),
        threshold: Number(threshold), enabled: rules.find(rule => rule.id === editing?.id)?.enabled ?? true })
    }}>
      <div className="alert-fields">
        {(market || scope === '*') && <select aria-label="监控对象" value={symbol} onChange={event => {
          const value = event.target.value
          setSymbol(value)
          setKind(value === '*' ? 'flow' : 'move')
        }}>
          {market ? <>
            {indexes.map(index => <option key={index.symbol} value={index.symbol}>{index.name}</option>)}
            <option value="*">主力净流入</option>
          </> : <>
            {watchlist.map(item => <option key={item.symbol} value={item.symbol}>{item.name} · {item.symbol.slice(2)}</option>)}
          </>}
        </select>}
        {windowed && <label>近<input type="number" aria-label="时间窗口（分钟）" required min="1" max="60"
          value={minutes} onChange={event => setMinutes(event.target.value)} />分钟</label>}
        {!market && <select aria-label="触发条件" value={kind}
          onChange={event => setKind(event.target.value as Rule['kind'])}>
          {(['move', 'gain', 'loss', 'above', 'below'] as const).map(value =>
            <option key={value} value={value}>{conditions[value]}</option>)}
        </select>}
        {market && <span>{conditions[kind]}</span>}
        <label><input type="number" aria-label="触发阈值" autoFocus={!!editing} required min="0.01" step="0.01"
          value={threshold} onChange={event => setThreshold(event.target.value)} />{unit(kind)}</label>
      </div>
      <div className="alert-actions">
        {editing && <button type="button" onClick={onCancel}>取消</button>}
        <button className="alert-save" disabled={duplicate}>
          {duplicate ? '已添加' : editing ? '保存修改' : '＋ 添加规则'}
        </button>
      </div>
    </form>
  )
}
