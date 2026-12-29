import { useMemo, useState } from 'react'
import {
  applyBatchRecipe, breakoutColumns, batchScopes, clearTargetsRules, formatRecipeSummary, hasBatchRecipe,
  removeRuleChip, setTargetsEnabled, toggleDay, toggleRuleChip,
  type BatchMode, type BatchRecipe, type BatchScopeKey, type BatchRow, type RuleChip,
} from './alert-batch'
import { flipRuleLabel, ruleSpecs, type AlertBook, type Rule } from './alert-book'
import { windowMinutes } from './alert-constants'
import { periodLabel, periods } from './breakout'
import { buildRecipe, draftFromRecipe, thresholds, type Draft, type ThresholdKind } from './batch-draft'
import { ConfirmButton } from '../ui/ConfirmButton'
import { Choices, SettingsDialog } from '../ui/SettingsDialog'
import { Switch } from '../ui/Switch'
import { isSecurityTarget, type Target } from './target-catalog'

type Props = {
  rules: Rule[]
  book: AlertBook
  anomalyTotal: number
  initialScope?: BatchScopeKey
  template: BatchRecipe
  onTemplateChange: (template: BatchRecipe) => void
  onOpenTarget: (target: Target) => void
  onChange: (rules: Rule[]) => void
  onClose: () => void
}

const filters = [
  { key: 'all', title: '全部' },
  { key: 'configured', title: '已配' },
  { key: 'unconfigured', title: '未配' },
] as const
type Filter = typeof filters[number]['key']
const modeLabels = { append: '追加', replace: '替换', remove: '移除' } satisfies Record<BatchMode, string>
const modes = (Object.keys(modeLabels) as BatchMode[]).map(key => ({ key, title: modeLabels[key] }))
type Composer = 'batch' | 'template'

export function AlertBatch({
  rules, book, anomalyTotal, initialScope, template, onTemplateChange, onOpenTarget, onChange, onClose,
}: Props) {
  const scopes = useMemo(() => batchScopes(book, anomalyTotal), [book, anomalyTotal])
  const [scope, setScope] = useState(() => scopes.find(item => item.key === initialScope)?.key ?? scopes[0]!.key)
  const { key, rows } = scopes.find(item => item.key === scope) ?? scopes[0]!
  const [filter, setFilter] = useState<Filter>('all')
  const [selected, setSelected] = useState<string[]>([])
  const [composer, setComposer] = useState<Composer>()
  const [mode, setMode] = useState<BatchMode>('append')
  const [batchDraft, setBatchDraft] = useState(() => draftFromRecipe({}))
  const [templateDraft, setTemplateDraft] = useState(() => draftFromRecipe(template, true))
  const [notice, setNotice] = useState('')

  const watched = useMemo(() => new Set(book.catalog.watched.keys()), [book])
  const bySymbol = useMemo(() => new Map(rows.map(row => [row.target.symbol, row])), [rows])
  const chosen = selected.map(symbol => bySymbol.get(symbol)).filter(row => row !== undefined)
  const targets = chosen.map(row => row.target)
  const count = targets.length
  const anyEnabled = chosen.some(row => row.chips.some(chip => chip.enabled))
  const anyPaused = chosen.some(row => row.chips.some(chip => !chip.enabled))
  const visible = filter === 'all' ? rows : rows.filter(row => row.configured === (filter === 'configured'))
  const checked = new Set(selected)
  const visibleCount = visible.filter(row => checked.has(row.target.symbol)).length
  const allChecked = visibleCount > 0 && visibleCount === visible.length
  const isTemplate = composer === 'template'
  const hasTemplate = hasBatchRecipe(template)
  const supportsAnomaly = key === 'stock' && anomalyTotal > 0

  function switchScope(next: BatchScopeKey) {
    setScope(next)
    setSelected([])
    setComposer(undefined)
    setNotice('')
  }

  function toggleSelection(items: BatchRow[], remove: boolean) {
    setNotice('')
    const next = new Set(selected)
    for (const { target } of items) {
      if (remove) next.delete(target.symbol)
      else next.add(target.symbol)
    }
    setSelected([...next])
  }

  function cancelSelection() {
    setSelected([])
    if (composer === 'batch') setComposer(undefined)
  }

  function toggleComposer(next: Composer) {
    setNotice('')
    if (next === 'template' && !isTemplate) setTemplateDraft(draftFromRecipe(template, true))
    setComposer(composer === next ? undefined : next)
  }

  function change(next: Rule[], message = '') {
    onChange(next)
    setNotice(message)
  }

  function enable(enabled: boolean) {
    change(setTargetsEnabled(rules, targets, enabled, watched), `已${enabled ? '开启' : '暂停'} ${count} 项`)
  }

  function clear() {
    change(clearTargetsRules(rules, targets, watched), `已清空 ${count} 项规则`)
  }

  function applyTemplate() {
    change(applyBatchRecipe(rules, targets, template, 'append', watched), `已对 ${count} 项套用默认模板`)
  }

  function saveTemplate(recipe: BatchRecipe) {
    onTemplateChange(recipe)
    if (isTemplate) setComposer(undefined)
    setNotice(isTemplate ? '已保存默认模板' : '已存为默认模板')
  }

  function clearTemplate() {
    onTemplateChange({})
    setTemplateDraft(draftFromRecipe({}, true))
    setNotice('已清空默认模板')
  }

  function apply(recipe: BatchRecipe) {
    const messages = {
      append: `已追加到 ${count} 项`,
      replace: `已替换 ${count} 项的同类规则`,
      remove: `已从 ${count} 项移除所选规则`,
    }
    change(applyBatchRecipe(rules, targets, recipe, mode, watched), messages[mode])
  }

  const controls = scopes.length > 1 && <Choices label="批量范围" className="alert-scopes batch-scopes"
    options={scopes} value={key} onChange={switchScope} />
  const panel = composer && <RecipeEditor
    action={isTemplate ? 'template' : mode} onMode={setMode}
    draft={isTemplate ? templateDraft : batchDraft} onChange={isTemplate ? setTemplateDraft : setBatchDraft}
    scope={key} targets={targets} supportsAnomaly={supportsAnomaly}
    onClear={hasTemplate ? clearTemplate : undefined} onSave={saveTemplate} onApply={apply}
    onClose={() => setComposer(undefined)} />

  return <SettingsDialog title="批量管理" onClose={onClose} controls={controls}>
    {key === 'stock' && <div className="batch-template-bar">
      <span className="batch-template-text">
        <small>新加自选模板</small>
        <span>{formatRecipeSummary(template).join(' · ') || '未设置'}</span>
      </span>
      <div className="batch-template-actions">
        {count > 0 && hasTemplate && <button type="button" onClick={applyTemplate}>套用</button>}
        <button type="button" aria-expanded={isTemplate} onClick={() => toggleComposer('template')}>
          {isTemplate ? '收起' : '编辑'}
        </button>
      </div>
    </div>}
    {isTemplate && panel}

    <div className="batch-toolbar">
      <label className="batch-select-all">
        <input type="checkbox" checked={allChecked} onChange={() => toggleSelection(visible, allChecked)}
          ref={input => { if (input) input.indeterminate = visibleCount > 0 && !allChecked }} />
        <span>全选{visible.length > 0 && <small> ({visible.length})</small>}</span>
      </label>
      <Choices label="筛选规则状态" className="batch-filters" options={filters} value={filter} onChange={setFilter} />
    </div>

    {visible.length === 0 ? <p className="batch-empty-list">当前筛选下没有标的</p> :
      <ul className="batch-list">
        {visible.map(row => <TargetRow key={row.target.symbol} row={row} checked={checked.has(row.target.symbol)}
          onSelect={remove => toggleSelection([row], remove)} onOpenTarget={onOpenTarget}
          onToggle={chip => change(toggleRuleChip(rules, chip, row.watched))}
          onRemove={chip => change(removeRuleChip(rules, chip, row.watched))} />)}
      </ul>}

    {(count > 0 || composer === 'batch' || notice) && <div className="batch-dock">
      {composer === 'batch' && panel}
      <div className="batch-footer">
        <div className="batch-footer-status">
          {count > 0 && <>
            <strong>已选 {count}</strong>
            <button type="button" onClick={cancelSelection}>取消</button>
          </>}
          {notice && <small role="status">{notice}</small>}
        </div>
        {count > 0 && <div className="batch-footer-actions">
          {anyEnabled && <button type="button" onClick={() => enable(false)}>暂停</button>}
          {anyPaused && <button type="button" onClick={() => enable(true)}>开启</button>}
          <ConfirmButton question={`清空所选 ${count} 项的全部报警规则？`} confirm="清空" onConfirm={clear}>清空</ConfirmButton>
          <button type="button" className="alert-save" aria-expanded={composer === 'batch'} onClick={() => toggleComposer('batch')}>
            {composer === 'batch' ? '收起规则' : '批量规则'}
          </button>
        </div>}
      </div>
    </div>}
  </SettingsDialog>
}

function TargetRow({ row, checked, onSelect, onOpenTarget, onToggle, onRemove }: {
  row: BatchRow
  checked: boolean
  onSelect: (remove: boolean) => void
  onOpenTarget: Props['onOpenTarget']
  onToggle: (chip: RuleChip) => void
  onRemove: (chip: RuleChip) => void
}) {
  const { target, watched, chips } = row
  const showCode = isSecurityTarget(target)
  return <li className="batch-row" data-selected={checked || undefined}>
    <div className="batch-row-head">
      <input type="checkbox" aria-label={`选择 ${target.name}`} checked={checked} onChange={() => onSelect(checked)} />
      <button type="button" className="batch-target" onClick={() => onOpenTarget(target)}>
        <span className="security-name-text">{target.name}</span>
        {showCode && <small>{target.symbol.slice(2)}</small>}
      </button>
      {showCode && !watched && <small className="batch-detached">未关注</small>}
    </div>
    <div className="batch-chips">
      {!chips.length && <small className="batch-empty">未设规则</small>}
      {chips.map(chip => <span key={chip.id} className="batch-chip" data-enabled={chip.enabled}>
        <button type="button" className="batch-chip-body" aria-pressed={chip.enabled}
          title={chip.enabled ? '点击暂停' : '点击开启'} onClick={() => onToggle(chip)}>
          <span>{chip.label}</span>
          {chip.value && <strong data-tone={chip.tone}>{chip.value}</strong>}
        </button>
        {chip.removable && <button type="button" className="batch-chip-remove" title="删除"
          aria-label={`删除 ${target.name} ${chip.label}`} onClick={() => onRemove(chip)}>×</button>}
      </span>)}
    </div>
  </li>
}

function RecipeEditor({ action, onMode, draft, onChange, scope, supportsAnomaly, targets, onApply, onSave, onClear, onClose }: {
  action: BatchMode | 'template'
  onMode: (mode: BatchMode) => void
  draft: Draft
  onChange: (draft: Draft) => void
  scope: BatchScopeKey
  supportsAnomaly: boolean
  targets: Target[]
  onApply: (recipe: BatchRecipe) => void
  onSave: (recipe: BatchRecipe) => void
  onClear?: () => void
  onClose: () => void
}) {
  const template = action === 'template'
  const daily = scope !== 'market'
  const days = daily ? periods : [1] as const
  const flip = daily ? ruleSpecs.flip.label
    : targets.length === 1 ? flipRuleLabel(targets[0]!) : '正负反转 / 涨跌反超'
  const { recipe, error } = buildRecipe(draft, action, daily, supportsAnomaly)
  const canApply = recipe && hasBatchRecipe(recipe)
  const canSave = scope === 'stock' && action !== 'remove' && canApply

  function save() {
    const saved = template ? recipe : buildRecipe(draft, 'template', daily, supportsAnomaly).recipe
    if (saved) onSave(saved)
  }

  return <div className="batch-composer" data-kind={template ? 'template' : 'batch'}>
    <div className="batch-composer-head">
      {template ? <strong>新加自选默认模板</strong> :
        <Choices label="批量动作" options={modes} value={action} onChange={onMode} />}
      <button type="button" onClick={onClose}>收起</button>
    </div>
    <div className="batch-composer-grid">
      <div className="batch-composer-group">
        {breakoutColumns.map(({ kind, label }) => <div className="batch-period-row" key={kind}>
          <small>{label}</small>
          <div className="batch-chip-picks">
            {days.map(day => <button type="button" key={day} aria-pressed={draft[kind].includes(day)}
              onClick={() => onChange({ ...draft, [kind]: toggleDay(draft[kind], day) })}>
              {periodLabel(day)}
            </button>)}
          </div>
        </div>)}
        <div className="batch-period-row">
          <small>开关</small>
          <div className="batch-chip-picks">
            <button type="button" aria-pressed={draft.flip} onClick={() => onChange({ ...draft, flip: !draft.flip })}>{flip}</button>
            {supportsAnomaly && !template && <button type="button" aria-pressed={draft.anomaly}
              onClick={() => onChange({ ...draft, anomaly: !draft.anomaly })}>异动</button>}
          </div>
        </div>
        {supportsAnomaly && template && <div className="batch-template-anomaly">
          <small>新加自选开启异动</small>
          <Switch aria-label="新加自选开启异动" checked={draft.anomaly}
            onChange={anomaly => onChange({ ...draft, anomaly })} />
        </div>}
      </div>
      {daily && <div className="batch-composer-group">
        <ThresholdFields draft={draft} removing={action === 'remove'} onChange={onChange} />
      </div>}
    </div>
    <div className="alert-actions batch-composer-actions">
      <small role="status" data-error={!!error}>{error}</small>
      {template && onClear && <button type="button" onClick={onClear}>清空</button>}
      {template ? <button type="button" className="alert-save" disabled={!!error} onClick={save}>保存模板</button> : <>
        {canSave && <button type="button" onClick={save}>存为模板</button>}
        <button type="button" className="alert-save" disabled={!targets.length || !canApply}
          onClick={() => recipe && onApply(recipe)}>
          {modeLabels[action]} ({targets.length})
        </button>
      </>}
    </div>
  </div>
}

function ThresholdFields({ draft, removing, onChange }: {
  draft: Draft; removing: boolean; onChange: (draft: Draft) => void
}) {
  function update(kind: ThresholdKind, patch: { enabled?: boolean; text?: string; minutes?: string }) {
    onChange({ ...draft, [kind]: { ...draft[kind], enabled: true, ...patch } })
  }

  if (removing) return <div className="batch-period-row">
    <small>阈值</small>
    <div className="batch-chip-picks">
      {thresholds.map(({ kind, label }) => <button type="button" key={kind} aria-pressed={draft[kind].enabled}
        onClick={() => update(kind, { enabled: !draft[kind].enabled })}>{label}</button>)}
    </div>
  </div>

  return thresholds.map(({ kind, caption, name }) => {
    const field = draft[kind]
    const focus = () => { if (!field.enabled) update(kind, { enabled: true }) }
    return <label className="batch-param" key={kind}>
      <input type="checkbox" checked={field.enabled} onChange={event => update(kind, { enabled: event.target.checked })} />
      {'minutes' in field && <input type="number" className="batch-min" aria-label={name + '分钟数'}
        min={windowMinutes.min} max={windowMinutes.max} value={field.minutes}
        onFocus={focus} onChange={event => update(kind, { minutes: event.target.value })} />}
      <span>{caption}</span>
      <input type="number" aria-label={name + '百分比'} min={0.1} step={0.5} value={field.text}
        onFocus={focus} onChange={event => update(kind, { text: event.target.value })} />
      <small>%</small>
    </label>
  })
}
