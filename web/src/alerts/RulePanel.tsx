import { SegmentedControl } from '../ui/SegmentedControl'
import { copy } from '../copy'
import { Switch } from '../ui/Switch'
import { BreakoutEditor } from './BreakoutEditor'
import type { BreakoutSource } from './breakout-view'
import { ruleKey, ruleSpecs, usesWindow, type Rule } from './alert-book'
import { windowMinutes } from './alert-constants'
import type { Quote, MinutePricePoint } from '../contract'
import { useRef, useState } from 'react'
import type { previewRule } from './alert-engine'
import { AlertPlot, AlertSparkline } from './AlertPlot'
import {
  changeThreshold,
  draftError,
  initialFields,
  ruleDescription,
  rulesForTarget,
  toggleDirection,
  toggleLink,
  type Field,
  type Fields,
  type Group,
  type Kind,
  type ThresholdRule,
} from './alert-rules'

type Source = BreakoutSource & {
  rules: Rule[]
  points: Parameters<typeof previewRule>[1]
  loading?: boolean
}

type PanelProps = Source & {
  groups: Group[]
  onChange: (rules: Rule[]) => void
}

export function QuoteRules({
  quote,
  ...props
}: Omit<PanelProps, 'points'> & {
  quote?: (Pick<Quote, 'price' | 'previous_close'> & { points: MinutePricePoint[] }) | null
}) {
  return (
    <RulePanel
      {...props}
      price={quote?.price ?? quote?.points.at(-1)?.price}
      previousClose={quote?.previous_close}
      points={quote?.points.map(({ time, price, high, low }) => ({ time, value: price, high, low })) ?? []}
    />
  )
}

export function RulePanel(props: PanelProps) {
  // Switching symbols keeps the selected tab, but discards the previous symbol's draft.
  const [selected, setGroup] = useState<Group | 'breakout'>()
  const group = props.groups.length ? (selected ?? props.groups[0]!) : 'breakout'
  return <RuleList key={props.target.symbol + props.date} {...props} group={group} setGroup={setGroup} />
}

function RuleList({
  groups,
  group,
  setGroup,
  onChange,
  ...source
}: PanelProps & {
  group: Group | 'breakout'
  setGroup: (next: Group | 'breakout') => void
}) {
  const { target, rules, points, previousClose } = source
  const [editingId, setEditingId] = useState<string>()
  const editor = useRef<HTMLDivElement>(null)
  const rows = rulesForTarget(rules, target.symbol, groups)
  const current = rows.find(row => row.rule.id === editingId)
  const editing = current && !('label' in current) ? current.rule : undefined

  function select(next: Group | 'breakout', id?: string) {
    if (groups.length) setGroup(next)
    setEditingId(id)
    if (id) editor.current?.scrollIntoView({ block: 'nearest' })
  }

  function save(next: ThresholdRule[]) {
    onChange([...rules.filter(rule => rule.id !== editing?.id), ...next])
    setEditingId(undefined)
  }

  function editorPanel() {
    if (group !== 'breakout')
      return (
        <div className='alert-editor'>
          <RuleEditor
            key={editing?.id ?? group.id}
            {...source}
            group={group}
            editing={editing}
            onCancel={() => setEditingId(undefined)}
            onSave={save}
          />
        </div>
      )
    return <BreakoutEditor {...source} onChange={onChange} />
  }

  return (
    <section>
      {target.kind !== 'etf' && <RuleTabs groups={groups} group={group} onChange={select} />}
      <div ref={editor}>{editorPanel()}</div>
      {rows.length > 0 && (
        <ul>
          {rows.map(row => {
            const { rule } = row
            const breakout = 'label' in row
            const { period, label, description } = breakout
              ? { period: '涨跌平', label: row.label, description: row.label }
              : ruleDescription(row.rule, row.group)
            return (
              <li key={rule.id} className='alert-rule' data-enabled={rule.enabled}>
                <button className='alert-card' aria-label={'编辑 ' + description} onClick={() => select(row.group, rule.id)}>
                  {!breakout && <AlertSparkline rule={row.rule} group={row.group} points={points} previousClose={previousClose} />}
                  <span>
                    {period && <small>{period}</small>}
                    <strong>{label}</strong>
                  </span>
                </button>
                <button
                  className='alert-remove'
                  aria-label={'删除 ' + description}
                  onClick={() => onChange(rules.filter(item => item.id !== rule.id))}
                >
                  删除
                </button>
                <Switch
                  aria-label={description}
                  checked={rule.enabled}
                  onChange={() => onChange(rules.map(item => (item.id === rule.id ? { ...rule, enabled: !rule.enabled } : item)))}
                />
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

export function RuleTabs({
  groups,
  group,
  onChange,
}: {
  groups: Group[]
  group: Group | 'breakout'
  onChange: (group: Group | 'breakout') => void
}) {
  const options = [...groups.map(({ id, title }) => ({ key: id, title })), { key: 'breakout', title: '涨跌平' }] as const
  return (
    <SegmentedControl
      className='alert-types'
      aria-label='报警类型'
      options={options}
      value={group === 'breakout' ? group : group.id}
      onChange={key => onChange(key === 'breakout' ? key : groups.find(item => item.id === key)!)}
    />
  )
}

function Thresholds({
  fields,
  group,
  value,
  onChange,
}: {
  fields: Fields
  group: Group
  value: (input: Field) => string
  onChange: (next: Fields) => void
}) {
  const step = 10 ** -(group.decimals ?? 2)
  function threshold(input: Field) {
    return (
      <span className='alert-number'>
        <input
          type='number'
          aria-label={ruleSpecs[input.kind].label}
          min={step}
          step={step}
          required
          disabled={!input.active}
          value={value(input)}
          onChange={event => onChange(changeThreshold(fields, input.kind, event.target.value))}
        />
        {group.unit}
      </span>
    )
  }

  if (fields.mode === 'single') {
    const [input] = fields.inputs
    return (
      <>
        {group.kinds.length === 1 ? (
          <span>{group.title}</span>
        ) : (
          <SegmentedControl
            className='alert-direction'
            sliding
            name='direction'
            aria-label='报警方向'
            options={group.kinds.map(key => ({ key, title: ruleSpecs[key].label }))}
            value={input.kind}
            onChange={kind => onChange(changeThreshold(fields, kind, value(input)))}
          />
        )}
        {threshold(input)}
      </>
    )
  }

  const { linked, inputs } = fields
  return (
    <div className='alert-pair' data-group={group.id}>
      {inputs.map(input => (
        <div key={input.kind} className='alert-threshold'>
          <button
            type='button'
            aria-pressed={input.active}
            title={(input.active ? '停用' : '启用') + ruleSpecs[input.kind].label}
            onClick={() => onChange(toggleDirection(fields, input.kind))}
          >
            <i className='alert-check' aria-hidden='true' />
            {ruleSpecs[input.kind].label}
          </button>
          {threshold(input)}
        </div>
      ))}
      <button
        type='button'
        className='alert-link'
        aria-label='联动涨跌幅'
        aria-pressed={linked}
        title={linked ? '取消联动' : '联动涨跌幅'}
        onClick={() => onChange(toggleLink(fields))}
      >
        <svg
          width='18'
          height='18'
          viewBox='0 0 24 24'
          fill='none'
          stroke='currentColor'
          strokeWidth='2'
          strokeLinecap='round'
          aria-hidden='true'
        >
          {linked ? (
            <path d='M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7' />
          ) : (
            <path d='M15 7l2-2a4 4 0 0 1 6 6l-2 2M9 17l-2 2a4 4 0 0 1-6-6l2-2M4 4l16 16' transform='translate(1 1) scale(.9)' />
          )}
        </svg>
      </button>
    </div>
  )
}

function RuleEditor({
  target,
  group,
  editing,
  rules,
  points,
  loading,
  previousClose,
  price,
  onSave,
  onCancel,
}: Source & {
  group: Group
  editing?: ThresholdRule
  onSave: (next: ThresholdRule[]) => void
  onCancel: () => void
}) {
  const [minutes, setMinutes] = useState(String(editing?.minutes ?? windowMinutes.initial))
  const [fields, setFields] = useState(() => initialFields(group, editing))
  const fallback = group.initial(price)
  const value = (input: Field) => input.text ?? fallback
  const draft: ThresholdRule[] = fields.inputs
    .filter(input => input.active)
    .map(input => ({
      target,
      id: editing?.id ?? 'draft-' + input.kind,
      kind: input.kind,
      threshold: Number(value(input)),
      minutes: Number(minutes),
      enabled: editing?.enabled ?? true,
    }))
  const duplicate = draft.some(next => rules.some(rule => rule.id !== editing?.id && ruleKey(rule) === ruleKey(next)))
  const error = draftError(group, draft)
  const message = loading ? copy.loadingIntraday : error
  function saveLabel() {
    if (duplicate) return '已添加'
    if (editing) return '保存修改'
    return draft.length > 1 ? '＋ 添加两条规则' : '＋ 添加规则'
  }

  function drag(kind: Kind, threshold: number) {
    setFields(changeThreshold(fields, kind, threshold.toFixed(group.decimals ?? 2)))
  }

  function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (error || duplicate) return
    onSave(draft.map(rule => ({ ...rule, id: editing?.id ?? Date.now() + '-' + rule.kind })))
  }

  return (
    <form onSubmit={submit}>
      <div className='alert-fields'>
        {usesWindow(group.id) && (
          <label className='alert-window'>
            近
            <input
              type='number'
              aria-label='时间窗口（分钟）'
              required
              min={windowMinutes.min}
              max={windowMinutes.max}
              value={minutes}
              onChange={event => setMinutes(event.target.value)}
            />
            分钟
          </label>
        )}
        <Thresholds fields={fields} group={group} value={value} onChange={setFields} />
      </div>
      {message ? (
        <div className='alert-plot'>
          <div className='alert-plot-area'>
            <small>{message}</small>
          </div>
        </div>
      ) : (
        <AlertPlot rules={draft} group={group} points={points} previousClose={previousClose} onDrag={drag} />
      )}
      <div className='alert-actions'>
        {editing && (
          <button type='button' onClick={onCancel}>
            {copy.cancel}
          </button>
        )}
        <button className='alert-save' disabled={!!error || duplicate}>
          {saveLabel()}
        </button>
      </div>
    </form>
  )
}
