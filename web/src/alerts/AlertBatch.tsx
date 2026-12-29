import { SegmentedControl } from '../ui/SegmentedControl'
import { copy, dialogs } from '../copy'
import { useMemo, useState } from 'react'
import {
  RuleBatch,
  batchScopes,
  formatRecipeSummary,
  hasBatchRecipe,
  removeRuleChip,
  thresholds,
  toggleDay,
  toggleRuleChip,
  type BatchMode,
  type BatchRecipe,
  type BatchRow,
  type BatchScope,
  type ThresholdKind,
} from './alert-batch'
import { breakoutColumns, flipRuleLabel, ruleSpecs, usesWindow, type AlertBook, type Rule } from './alert-book'
import { windowMinutes } from './alert-constants'
import { periodLabel, periods } from './breakout'
import { buildRecipe, draftFromRecipe, type Draft } from './batch-draft'
import { ConfirmButton } from '../ui/ConfirmButton'
import { SettingsDialog } from '../ui/SettingsDialog'
import { Switch } from '../ui/Switch'
import { isSecurityTarget, marketTargets, type Target, type TargetScope } from './target-catalog'

type Props = {
  book: AlertBook
  hidden: string[]
  initialScope?: TargetScope
  template: BatchRecipe
  onTemplateChange: (template: BatchRecipe) => void
  onOpenTarget: (target: Target) => void
  onChange: (rules: Rule[]) => void
  onClose: () => void
}

const templateAnomaly = '新加自选开启异动'
const filters = [
  { key: 'all', title: '全部' },
  { key: 'configured', title: '已配' },
  { key: 'unconfigured', title: '未配' },
] as const
type Filter = (typeof filters)[number]['key']
const modeLabels = { append: '追加', replace: '替换', remove: '移除' } satisfies Record<BatchMode, string>
const modes = (Object.keys(modeLabels) as BatchMode[]).map(key => ({ key, title: modeLabels[key] }))
type Composer = 'batch' | 'template'

export function AlertBatch({ book, hidden, initialScope, template, onTemplateChange, onOpenTarget, onChange, onClose }: Props) {
  const scopes = useMemo(() => batchScopes(book, hidden), [book, hidden])
  const [scopeKey, setScope] = useState(initialScope)
  const scope = scopes.find(item => item.key === scopeKey) ?? scopes[0]!
  const { key, rows } = scope
  const [filter, setFilter] = useState<Filter>('all')
  const [selected, setSelected] = useState(() => new Set<string>())
  const [composer, setComposer] = useState<Composer>()
  const [mode, setMode] = useState<BatchMode>('append')
  const batchDraft = useState(() => draftFromRecipe({}))
  const templateDraft = useState(() => draftFromRecipe(template, true))
  const [notice, setNotice] = useState('')

  const bySymbol = useMemo(() => new Map(rows.map(row => [row.target.symbol, row])), [rows])
  const chosen = [...selected].map(symbol => bySymbol.get(symbol)).filter(row => row !== undefined)
  const targets = chosen.map(row => row.target)
  const batch = RuleBatch.selected(book, targets)
  const count = targets.length
  const visible = filter === 'all' ? rows : rows.filter(row => row.configured === (filter === 'configured'))
  const visibleCount = visible.filter(row => selected.has(row.target.symbol)).length
  const allChecked = visibleCount > 0 && visibleCount === visible.length
  const isTemplate = composer === 'template'
  const hasTemplate = hasBatchRecipe(template)
  const [draft, setDraft] = isTemplate ? templateDraft : batchDraft
  const [, setTemplateDraft] = templateDraft

  function switchScope(next: TargetScope) {
    setScope(next)
    setSelected(new Set())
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
    setSelected(next)
  }

  function cancelSelection() {
    setSelected(new Set())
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
    change(batch.setEnabled(enabled), `已${enabled ? '开启' : '暂停'} ${count} 项`)
  }

  function clear() {
    change(batch.clear(), `已清空 ${count} 项规则`)
  }

  function applyTemplate() {
    change(batch.apply(template, 'append'), `已对 ${count} 项套用${copy.watchTemplate}`)
  }

  function saveTemplate(recipe: BatchRecipe) {
    onTemplateChange(recipe)
    if (isTemplate) setComposer(undefined)
    setNotice(`已保存${copy.watchTemplate}`)
  }

  function clearTemplate() {
    onTemplateChange({})
    setTemplateDraft(draftFromRecipe({}, true))
    setNotice(`已清空${copy.watchTemplate}`)
  }

  function apply(recipe: BatchRecipe) {
    const messages = {
      append: `已追加到 ${count} 项`,
      replace: `已替换 ${count} 项的同类规则`,
      remove: `已从 ${count} 项移除所选规则`,
    }
    change(batch.apply(recipe, mode), messages[mode])
  }

  const controls = scopes.length > 1 && (
    <SegmentedControl aria-label='批量范围' className='alert-scopes batch-scopes' options={scopes} value={key} onChange={switchScope} />
  )

  function renderComposer() {
    const action = isTemplate ? 'template' : mode
    const { recipe, error } = buildRecipe(draft, action, scope)
    const canApply = recipe && hasBatchRecipe(recipe)
    const canSave = key === 'stock' && action !== 'remove' && canApply

    function save() {
      const saved = isTemplate ? recipe : buildRecipe(draft, 'template', scope).recipe
      if (saved) saveTemplate(saved)
    }

    return (
      <div className='batch-composer' data-kind={composer}>
        <div className='batch-composer-head'>
          {isTemplate ? (
            <strong>{copy.watchTemplate}</strong>
          ) : (
            <SegmentedControl className='alert-scopes' aria-label='批量动作' options={modes} value={mode} onChange={setMode} />
          )}
          <button type='button' onClick={() => setComposer(undefined)}>
            收起
          </button>
        </div>
        <RecipeFields action={action} scope={scope} targets={targets} draft={draft} onChange={setDraft} />
        <div className='alert-actions batch-composer-actions'>
          <small role='status' data-error={!!error}>
            {error}
          </small>
          {isTemplate && hasTemplate && (
            <button type='button' onClick={clearTemplate}>
              清空
            </button>
          )}
          {isTemplate ? (
            <button type='button' className='alert-save' disabled={!!error} onClick={save}>
              保存模板
            </button>
          ) : (
            <>
              {canSave && (
                <button type='button' onClick={save}>
                  存为模板
                </button>
              )}
              <button type='button' className='alert-save' disabled={!count || !canApply} onClick={() => recipe && apply(recipe)}>
                {modeLabels[mode]} ({count})
              </button>
            </>
          )}
        </div>
      </div>
    )
  }

  function renderTarget(row: BatchRow) {
    const { target, watched, chips } = row
    const checked = selected.has(target.symbol)
    const showCode = isSecurityTarget(target)
    return (
      <li key={target.symbol} className='batch-row' data-selected={checked || undefined}>
        <div className='batch-row-head'>
          <input type='checkbox' aria-label={`选择 ${target.name}`} checked={checked} onChange={() => toggleSelection([row], checked)} />
          <button type='button' className='batch-target' onClick={() => onOpenTarget(target)}>
            <span className='security-name-text'>{target.name}</span>
            {showCode && <small>{target.symbol.slice(2)}</small>}
          </button>
          {showCode && !watched && <small className='batch-detached'>未关注</small>}
        </div>
        <div className='batch-chips'>
          {!chips.length && <small className='batch-empty'>未设规则</small>}
          {chips.map(chip => (
            <span key={chip.id} className='batch-chip' data-enabled={chip.enabled}>
              <button
                type='button'
                className='batch-chip-body'
                aria-pressed={chip.enabled}
                title={chip.enabled ? '点击暂停' : '点击开启'}
                onClick={() => change(toggleRuleChip(book, chip))}
              >
                <span>{chip.label}</span>
                {chip.value && <strong data-tone={chip.tone}>{chip.value}</strong>}
              </button>
              {chip.removable && (
                <button
                  type='button'
                  className='batch-chip-remove'
                  title='删除'
                  aria-label={`删除 ${target.name} ${chip.label}`}
                  onClick={() => change(removeRuleChip(book, chip))}
                >
                  ×
                </button>
              )}
            </span>
          ))}
        </div>
      </li>
    )
  }

  function footer() {
    if (!count && composer !== 'batch' && !notice) return
    const anyEnabled = chosen.some(row => row.chips.some(chip => chip.enabled))
    const anyPaused = chosen.some(row => row.chips.some(chip => !chip.enabled))
    return (
      <div className='batch-dock'>
        {composer === 'batch' && renderComposer()}
        <div className='batch-footer'>
          <div className='batch-footer-status'>
            {count > 0 && (
              <>
                <strong>已选 {count}</strong>
                <button type='button' onClick={cancelSelection}>
                  {copy.cancel}
                </button>
              </>
            )}
            {notice && <small role='status'>{notice}</small>}
          </div>
          {count > 0 && (
            <div className='batch-footer-actions'>
              {anyEnabled && (
                <button type='button' onClick={() => enable(false)}>
                  暂停
                </button>
              )}
              {anyPaused && (
                <button type='button' onClick={() => enable(true)}>
                  开启
                </button>
              )}
              <ConfirmButton question={`清空所选 ${count} 项的全部报警规则？`} confirm='清空' onConfirm={clear}>
                清空
              </ConfirmButton>
              <button type='button' className='alert-save' aria-expanded={composer === 'batch'} onClick={() => toggleComposer('batch')}>
                {composer === 'batch' ? '收起规则' : '批量规则'}
              </button>
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <SettingsDialog title={dialogs.batch} onClose={onClose} controls={controls}>
      {key === 'stock' && (
        <div className='batch-template-bar'>
          <span className='batch-template-text'>
            <small>{copy.watchTemplate}</small>
            <span>{formatRecipeSummary(template).join(' · ') || copy.notSet}</span>
          </span>
          <div className='batch-template-actions'>
            {count > 0 && hasTemplate && (
              <button type='button' onClick={applyTemplate}>
                套用
              </button>
            )}
            <button type='button' aria-expanded={isTemplate} onClick={() => toggleComposer('template')}>
              {isTemplate ? '收起' : '编辑'}
            </button>
          </div>
        </div>
      )}
      {isTemplate && renderComposer()}

      <div className='batch-toolbar'>
        <label className='batch-select-all'>
          <input
            type='checkbox'
            checked={allChecked}
            onChange={() => toggleSelection(visible, allChecked)}
            ref={input => {
              if (input) input.indeterminate = visibleCount > 0 && !allChecked
            }}
          />
          <span>全选{visible.length > 0 && <small> ({visible.length})</small>}</span>
        </label>
        <SegmentedControl aria-label='筛选规则状态' options={filters} value={filter} onChange={setFilter} />
      </div>

      {visible.length === 0 ? (
        <p className='batch-empty-list'>当前筛选下没有标的</p>
      ) : (
        <ul className='batch-list'>{visible.map(renderTarget)}</ul>
      )}

      {footer()}
    </SettingsDialog>
  )
}

function marketFlipLabel(targets: Target[]) {
  if (targets.length === 1) return flipRuleLabel(targets[0]!)
  return marketTargets.map(flipRuleLabel).join(' / ')
}

function RecipeFields({
  action,
  draft,
  onChange,
  scope,
  targets,
}: {
  action: BatchMode | 'template'
  draft: Draft
  onChange: (draft: Draft) => void
  scope: BatchScope
  targets: Target[]
}) {
  const template = action === 'template'
  const { supportsAnomaly, supportsDailyBreakout: daily } = scope
  const days = daily ? periods : ([1] as const)
  const flip = daily ? ruleSpecs.flip.label : marketFlipLabel(targets)
  return (
    <div className='batch-composer-grid'>
      <div className='batch-composer-group'>
        {breakoutColumns.map(({ kind, label }) => (
          <div className='batch-period-row' key={kind}>
            <small>{label}</small>
            <div className='batch-chip-picks'>
              {days.map(day => (
                <button
                  type='button'
                  key={day}
                  aria-pressed={draft[kind].includes(day)}
                  onClick={() => onChange({ ...draft, [kind]: toggleDay(draft[kind], day) })}
                >
                  {periodLabel(day)}
                </button>
              ))}
            </div>
          </div>
        ))}
        <div className='batch-period-row'>
          <small>开关</small>
          <div className='batch-chip-picks'>
            <button type='button' aria-pressed={draft.flip} onClick={() => onChange({ ...draft, flip: !draft.flip })}>
              {flip}
            </button>
            {supportsAnomaly && !template && (
              <button type='button' aria-pressed={draft.anomaly} onClick={() => onChange({ ...draft, anomaly: !draft.anomaly })}>
                {ruleSpecs.anomaly.label}
              </button>
            )}
          </div>
        </div>
        {supportsAnomaly && template && (
          <div className='batch-template-anomaly'>
            <small>{templateAnomaly}</small>
            <Switch aria-label={templateAnomaly} checked={draft.anomaly} onChange={anomaly => onChange({ ...draft, anomaly })} />
          </div>
        )}
      </div>
      {daily && (
        <div className='batch-composer-group'>
          <ThresholdFields draft={draft} removing={action === 'remove'} onChange={onChange} />
        </div>
      )}
    </div>
  )
}

function ThresholdFields({ draft, removing, onChange }: { draft: Draft; removing: boolean; onChange: (draft: Draft) => void }) {
  function update(kind: ThresholdKind, patch: { enabled?: boolean; text?: string; minutes?: string }) {
    onChange({ ...draft, [kind]: { ...draft[kind], enabled: true, ...patch } })
  }

  if (removing)
    return (
      <div className='batch-period-row'>
        <small>阈值</small>
        <div className='batch-chip-picks'>
          {thresholds.map(({ kind, caption, name }) => (
            <button
              type='button'
              key={kind}
              aria-pressed={draft[kind].enabled}
              onClick={() => update(kind, { enabled: !draft[kind].enabled })}
            >
              {usesWindow(ruleSpecs[kind].editor) ? name : caption}
            </button>
          ))}
        </div>
      </div>
    )

  return thresholds.map(({ kind, caption, name }) => {
    const field = draft[kind]
    const focus = () => {
      if (!field.enabled) update(kind, { enabled: true })
    }
    return (
      <label className='batch-param' key={kind}>
        <input type='checkbox' checked={field.enabled} onChange={event => update(kind, { enabled: event.target.checked })} />
        {'minutes' in field && (
          <input
            type='number'
            className='batch-min'
            aria-label={name + '分钟数'}
            min={windowMinutes.min}
            max={windowMinutes.max}
            value={field.minutes}
            onFocus={focus}
            onChange={event => update(kind, { minutes: event.target.value })}
          />
        )}
        <span>{caption}</span>
        <input
          type='number'
          aria-label={name + '百分比'}
          min={0.1}
          step={0.5}
          value={field.text}
          onFocus={focus}
          onChange={event => update(kind, { text: event.target.value })}
        />
        <small>%</small>
      </label>
    )
  })
}
