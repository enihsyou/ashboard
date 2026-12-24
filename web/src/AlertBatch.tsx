import { useMemo, useState } from 'react'
import {
  applyBatchRecipe, batchScopes, clearTargetsRules, formatRecipeSummary, hasBatchRecipe,
  removeRuleChip, setTargetsEnabled, toggleRuleChip,
  type BatchMode, type BatchRecipe, type BatchScopeKey,
} from './alert-batch'
import { flipRuleLabel, ruleSpecs, validWindow, type AlertBook, type Rule } from './alert-book'
import { windowMinutes } from './alert-constants'
import { periodLabel, periods, type Period } from './breakout'
import { ConfirmButton } from './ConfirmButton'
import { SettingsDialog } from './SettingsDialog'
import { Switch } from './Switch'
import type { Target } from './target-catalog'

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

type Filter = 'all' | 'configured' | 'unconfigured'

const filters: readonly { value: Filter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'configured', label: '已配' },
  { value: 'unconfigured', label: '未配' },
]

const modes: readonly { value: BatchMode; label: string }[] = [
  { value: 'append', label: '追加' },
  { value: 'replace', label: '替换' },
  { value: 'remove', label: '移除' },
]

type Draft = {
  newHigh: Period[]
  newLow: Period[]
  flip: boolean
  anomaly: boolean
  gainOn: boolean
  gain: string
  lossOn: boolean
  loss: string
  riseOn: boolean
  riseMin: string
  rise: string
  fallOn: boolean
  fallMin: string
  fall: string
}

function draftFromRecipe(recipe: BatchRecipe, defaultAnomaly = false): Draft {
  return {
    newHigh: recipe.newHigh ? [...recipe.newHigh] : [],
    newLow: recipe.newLow ? [...recipe.newLow] : [],
    flip: !!recipe.flip,
    anomaly: recipe.anomaly ?? defaultAnomaly,
    gainOn: recipe.gain !== undefined,
    gain: String(recipe.gain ?? 4),
    lossOn: recipe.loss !== undefined,
    loss: String(recipe.loss ?? 4),
    riseOn: recipe.rise !== undefined,
    riseMin: String(recipe.rise?.minutes ?? windowMinutes.initial),
    rise: String(recipe.rise?.threshold ?? 2),
    fallOn: recipe.fall !== undefined,
    fallMin: String(recipe.fall?.minutes ?? windowMinutes.initial),
    fall: String(recipe.fall?.threshold ?? 2),
  }
}

function toggleDay(list: Period[], day: Period) {
  return periods.filter(item => list.includes(item) !== (item === day))
}

function buildRecipe(draft: Draft, options: {
  isTemplate: boolean
  mode: BatchMode
  supportsDaily: boolean
  supportsAnomaly: boolean
}): { recipe?: BatchRecipe; error?: string } {
  const { isTemplate, mode, supportsDaily, supportsAnomaly } = options
  const recipe: BatchRecipe = {}
  const removing = !isTemplate && mode === 'remove'

  if (draft.newHigh.length) recipe.newHigh = supportsDaily ? draft.newHigh : draft.newHigh.filter(day => day === 1)
  if (recipe.newHigh && !recipe.newHigh.length) delete recipe.newHigh
  if (draft.newLow.length) recipe.newLow = supportsDaily ? draft.newLow : draft.newLow.filter(day => day === 1)
  if (recipe.newLow && !recipe.newLow.length) delete recipe.newLow
  if (draft.flip) recipe.flip = true

  if (supportsAnomaly) {
    if (isTemplate) {
      if (!draft.anomaly) recipe.anomaly = false
    } else if (draft.anomaly) {
      recipe.anomaly = !removing
    }
  }

  if (supportsDaily) {
    if (draft.gainOn) {
      const value = removing ? 1 : Number(draft.gain)
      if (!Number.isFinite(value) || value <= 0) return { error: '请输入有效日涨幅' }
      recipe.gain = value
    }
    if (draft.lossOn) {
      const value = removing ? 1 : Number(draft.loss)
      if (!Number.isFinite(value) || value <= 0) return { error: '请输入有效日跌幅' }
      recipe.loss = value
    }
    if (draft.riseOn) {
      const minutes = removing ? windowMinutes.initial : Number(draft.riseMin)
      const threshold = removing ? 1 : Number(draft.rise)
      if (!validWindow(minutes) || !Number.isFinite(threshold) || threshold <= 0) return { error: '请输入有效涨速条件' }
      recipe.rise = { minutes, threshold }
    }
    if (draft.fallOn) {
      const minutes = removing ? windowMinutes.initial : Number(draft.fallMin)
      const threshold = removing ? 1 : Number(draft.fall)
      if (!validWindow(minutes) || !Number.isFinite(threshold) || threshold <= 0) return { error: '请输入有效跌速条件' }
      recipe.fall = { minutes, threshold }
    }
  }

  return { recipe }
}

export function AlertBatch({
  rules, book, anomalyTotal, initialScope, template, onTemplateChange, onOpenTarget, onChange, onClose,
}: Props) {
  const scopes = useMemo(() => batchScopes(book, anomalyTotal), [book, anomalyTotal])
  const [scopeKey, setScopeKey] = useState<BatchScopeKey>(() =>
    scopes.some(item => item.key === initialScope) ? initialScope! : (scopes[0]?.key ?? 'market'))
  const scope = scopes.find(item => item.key === scopeKey) ?? scopes[0]
  const [filter, setFilter] = useState<Filter>('all')
  const [selected, setSelected] = useState<string[]>([])
  const [composer, setComposer] = useState<'batch' | 'template'>()
  const [mode, setMode] = useState<BatchMode>('append')
  const [batchDraft, setBatchDraft] = useState<Draft>(() => draftFromRecipe({}))
  const [templateDraft, setTemplateDraft] = useState<Draft>(() => draftFromRecipe(template, true))
  const [notice, setNotice] = useState('')

  const watchedSymbols = useMemo(() => new Set(book.catalog.watched.keys()), [book])
  const rows = useMemo(() => scope?.rows ?? [], [scope])
  const visible = useMemo(() => rows.filter(row => {
    if (filter === 'configured') return row.configured
    if (filter === 'unconfigured') return !row.configured
    return true
  }), [rows, filter])

  const rowBySymbol = useMemo(() => new Map(rows.map(row => [row.target.symbol, row])), [rows])
  const selectedRows = useMemo(
    () => selected.map(symbol => rowBySymbol.get(symbol)).filter((row): row is NonNullable<typeof row> => !!row),
    [selected, rowBySymbol],
  )
  const selectedSet = useMemo(() => new Set(selectedRows.map(row => row.target.symbol)), [selectedRows])
  const visibleSelectedCount = visible.filter(row => selectedSet.has(row.target.symbol)).length
  const allVisibleSelected = visible.length > 0 && visibleSelectedCount === visible.length
  const partialVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected

  const activeScopeKey = scope?.key ?? 'stock'
  const supportsDaily = activeScopeKey !== 'market'
  const supportsAnomaly = activeScopeKey === 'stock' && anomalyTotal > 0
  const periodChoices: readonly Period[] = supportsDaily ? periods : [1]
  const templateSummary = formatRecipeSummary(template)
  const isTemplate = composer === 'template'
  const draft = isTemplate ? templateDraft : batchDraft
  const setDraft = isTemplate ? setTemplateDraft : setBatchDraft
  const removing = !isTemplate && mode === 'remove'
  const built = composer ? buildRecipe(draft, { isTemplate, mode, supportsDaily, supportsAnomaly }) : {}
  const canApply = !!built.recipe && hasBatchRecipe(built.recipe)

  function switchScope(next: BatchScopeKey) {
    setScopeKey(next)
    setSelected([])
    setComposer(undefined)
    setNotice('')
  }

  function toggleRow(symbol: string) {
    setNotice('')
    setSelected(current => current.includes(symbol) ? current.filter(item => item !== symbol) : [...current, symbol])
  }

  function toggleAllVisible() {
    setNotice('')
    const visibleSymbols = visible.map(row => row.target.symbol)
    if (allVisibleSelected) {
      const drop = new Set(visibleSymbols)
      setSelected(current => current.filter(symbol => !drop.has(symbol)))
    } else {
      setSelected(current => [...new Set([...current, ...visibleSymbols])])
    }
  }

  function openBatchComposer() {
    setNotice('')
    if (composer === 'batch') {
      setComposer(undefined)
      return
    }
    setComposer('batch')
  }

  function openTemplateComposer() {
    setNotice('')
    if (composer === 'template') {
      setComposer(undefined)
      return
    }
    setTemplateDraft(draftFromRecipe(template, true))
    setComposer('template')
  }

  function applyComposer() {
    if (!built.recipe) return
    if (isTemplate) {
      onTemplateChange(built.recipe)
      setComposer(undefined)
      setNotice('已保存默认模板')
      return
    }
    if (!selectedRows.length || !hasBatchRecipe(built.recipe)) return
    const targets = selectedRows.map(row => row.target)
    onChange(applyBatchRecipe(rules, targets, built.recipe, mode, watchedSymbols))
    setNotice(mode === 'remove'
      ? `已从 ${targets.length} 项移除所选规则`
      : mode === 'replace'
        ? `已替换 ${targets.length} 项的同类规则`
        : `已追加到 ${targets.length} 项`)
  }

  function saveDraftAsTemplate() {
    const templateBuilt = buildRecipe(batchDraft, { isTemplate: true, mode: 'append', supportsDaily: true, supportsAnomaly })
    if (!templateBuilt.recipe) return
    onTemplateChange(templateBuilt.recipe)
    setNotice('已存为默认模板')
  }

  function applySavedTemplate() {
    if (!selectedRows.length || !hasBatchRecipe(template)) return
    const targets = selectedRows.map(row => row.target)
    onChange(applyBatchRecipe(rules, targets, template, 'append', watchedSymbols))
    setNotice(`已对 ${targets.length} 项套用默认模板`)
  }

  const anyEnabled = selectedRows.some(row => row.chips.some(chip => chip.toggleable && chip.enabled))
  const anyPaused = selectedRows.some(row => row.chips.some(chip => chip.toggleable && !chip.enabled))
  const flipToggleLabel = !isTemplate && activeScopeKey === 'market'
    ? selectedRows.length === 1 ? flipRuleLabel(selectedRows[0]!.target) : '正负反转 / 涨跌反超'
    : ruleSpecs.flip.label

  const composerPanel = composer && <div className="batch-composer" data-kind={composer}>
    <div className="batch-composer-head">
      {isTemplate ? <strong>新加自选默认模板</strong>
        : <div className="alert-scopes" role="group" aria-label="批量动作">
          {modes.map(item => <button type="button" key={item.value} aria-pressed={mode === item.value}
            onClick={() => setMode(item.value)}>{item.label}</button>)}
        </div>}
      <button type="button" onClick={() => setComposer(undefined)}>收起</button>
    </div>

    <div className="batch-composer-grid">
      <div className="batch-composer-group">
        <div className="batch-period-row">
          <small>新高</small>
          <div className="batch-chip-picks">
            {periodChoices.map(day => <button type="button" key={day} aria-pressed={draft.newHigh.includes(day)}
              onClick={() => setDraft(d => ({ ...d, newHigh: toggleDay(d.newHigh, day) }))}>{periodLabel(day)}</button>)}
          </div>
        </div>
        <div className="batch-period-row">
          <small>新低</small>
          <div className="batch-chip-picks">
            {periodChoices.map(day => <button type="button" key={day} aria-pressed={draft.newLow.includes(day)}
              onClick={() => setDraft(d => ({ ...d, newLow: toggleDay(d.newLow, day) }))}>{periodLabel(day)}</button>)}
          </div>
        </div>
        <div className="batch-period-row">
          <small>开关</small>
          <div className="batch-chip-picks">
            <button type="button" aria-pressed={draft.flip}
              onClick={() => setDraft(d => ({ ...d, flip: !d.flip }))}>{flipToggleLabel}</button>
            {supportsAnomaly && !isTemplate && <button type="button" aria-pressed={draft.anomaly}
              onClick={() => setDraft(d => ({ ...d, anomaly: !d.anomaly }))}>异动</button>}
          </div>
        </div>
        {supportsAnomaly && isTemplate && <div className="batch-template-anomaly">
          <small>新加自选开启异动</small>
          <Switch aria-label="新加自选开启异动" checked={draft.anomaly}
            onChange={checked => setDraft(d => ({ ...d, anomaly: checked }))} />
        </div>}
      </div>

      {supportsDaily && <div className="batch-composer-group">
        {removing ? <div className="batch-period-row">
          <small>阈值</small>
          <div className="batch-chip-picks">
            <button type="button" aria-pressed={draft.gainOn}
              onClick={() => setDraft(d => ({ ...d, gainOn: !d.gainOn }))}>日涨</button>
            <button type="button" aria-pressed={draft.lossOn}
              onClick={() => setDraft(d => ({ ...d, lossOn: !d.lossOn }))}>日跌</button>
            <button type="button" aria-pressed={draft.riseOn}
              onClick={() => setDraft(d => ({ ...d, riseOn: !d.riseOn }))}>涨速</button>
            <button type="button" aria-pressed={draft.fallOn}
              onClick={() => setDraft(d => ({ ...d, fallOn: !d.fallOn }))}>跌速</button>
          </div>
        </div> : <>
          <label className="batch-param">
            <input type="checkbox" checked={draft.gainOn}
              onChange={event => setDraft(d => ({ ...d, gainOn: event.target.checked }))} />
            <span>日涨</span>
            <input type="number" aria-label="日涨幅百分比" min={0.1} step={0.5} value={draft.gain}
              onFocus={() => setDraft(d => d.gainOn ? d : { ...d, gainOn: true })}
              onChange={event => setDraft(d => ({ ...d, gainOn: true, gain: event.target.value }))} />
            <small>%</small>
          </label>
          <label className="batch-param">
            <input type="checkbox" checked={draft.lossOn}
              onChange={event => setDraft(d => ({ ...d, lossOn: event.target.checked }))} />
            <span>日跌</span>
            <input type="number" aria-label="日跌幅百分比" min={0.1} step={0.5} value={draft.loss}
              onFocus={() => setDraft(d => d.lossOn ? d : { ...d, lossOn: true })}
              onChange={event => setDraft(d => ({ ...d, lossOn: true, loss: event.target.value }))} />
            <small>%</small>
          </label>
          <label className="batch-param">
            <input type="checkbox" checked={draft.riseOn}
              onChange={event => setDraft(d => ({ ...d, riseOn: event.target.checked }))} />
            <input type="number" className="batch-min" aria-label="涨速分钟数"
              min={windowMinutes.min} max={windowMinutes.max} value={draft.riseMin}
              onFocus={() => setDraft(d => d.riseOn ? d : { ...d, riseOn: true })}
              onChange={event => setDraft(d => ({ ...d, riseOn: true, riseMin: event.target.value }))} />
            <span>分涨</span>
            <input type="number" aria-label="涨速百分比" min={0.1} step={0.5} value={draft.rise}
              onFocus={() => setDraft(d => d.riseOn ? d : { ...d, riseOn: true })}
              onChange={event => setDraft(d => ({ ...d, riseOn: true, rise: event.target.value }))} />
            <small>%</small>
          </label>
          <label className="batch-param">
            <input type="checkbox" checked={draft.fallOn}
              onChange={event => setDraft(d => ({ ...d, fallOn: event.target.checked }))} />
            <input type="number" className="batch-min" aria-label="跌速分钟数"
              min={windowMinutes.min} max={windowMinutes.max} value={draft.fallMin}
              onFocus={() => setDraft(d => d.fallOn ? d : { ...d, fallOn: true })}
              onChange={event => setDraft(d => ({ ...d, fallOn: true, fallMin: event.target.value }))} />
            <span>分跌</span>
            <input type="number" aria-label="跌速百分比" min={0.1} step={0.5} value={draft.fall}
              onFocus={() => setDraft(d => d.fallOn ? d : { ...d, fallOn: true })}
              onChange={event => setDraft(d => ({ ...d, fallOn: true, fall: event.target.value }))} />
            <small>%</small>
          </label>
        </>}
      </div>}
    </div>

    <div className="alert-actions batch-composer-actions">
      <small role="status" data-error={!!built.error}>{built.error ?? ''}</small>
      {isTemplate ? <>
        {hasBatchRecipe(template) && <button type="button" onClick={() => {
          onTemplateChange({})
          setTemplateDraft(draftFromRecipe({}, true))
          setNotice('已清空默认模板')
        }}>清空</button>}
        <button type="button" className="alert-save" disabled={!!built.error} onClick={applyComposer}>保存模板</button>
      </> : <>
        {activeScopeKey === 'stock' && !removing && canApply && <button type="button" onClick={saveDraftAsTemplate}>存为模板</button>}
        <button type="button" className="alert-save" disabled={!selectedRows.length || !canApply || !!built.error}
          onClick={applyComposer}>
          {mode === 'remove' ? `移除 (${selectedRows.length})`
            : mode === 'replace' ? `替换 (${selectedRows.length})` : `追加 (${selectedRows.length})`}
        </button>
      </>}
    </div>
  </div>

  const showDock = selectedRows.length > 0 || composer === 'batch' || !!notice

  return <SettingsDialog title="批量管理" onClose={onClose}
    controls={scopes.length > 1 && <div className="alert-scopes batch-scopes" role="group" aria-label="批量范围">
      {scopes.map(item => <button type="button" key={item.key} aria-pressed={item.key === activeScopeKey}
        onClick={() => switchScope(item.key)}>{item.title}</button>)}
    </div>}>
    {activeScopeKey === 'stock' && <div className="batch-template-bar">
      <span className="batch-template-text">
        <small>新加自选模板</small>
        <span>{templateSummary.length ? templateSummary.join(' · ') : '未设置'}</span>
      </span>
      <div className="batch-template-actions">
        {selectedRows.length > 0 && hasBatchRecipe(template) && <button type="button" onClick={applySavedTemplate}>套用</button>}
        <button type="button" aria-expanded={isTemplate} onClick={openTemplateComposer}>{isTemplate ? '收起' : '编辑'}</button>
      </div>
    </div>}

    {isTemplate && composerPanel}

    <div className="batch-toolbar">
      <label className="batch-select-all">
        <input type="checkbox" checked={allVisibleSelected}
          ref={input => { if (input) input.indeterminate = partialVisibleSelected }}
          onChange={toggleAllVisible} />
        <span>全选{visible.length > 0 && <small> ({visible.length})</small>}</span>
      </label>
      <div className="batch-filters" role="group" aria-label="筛选规则状态">
        {filters.map(item => <button type="button" key={item.value} aria-pressed={filter === item.value}
          onClick={() => setFilter(item.value)}>{item.label}</button>)}
      </div>
    </div>

    {visible.length === 0 ? <p className="batch-empty-list">当前筛选下没有标的</p>
      : <ul className="batch-list">
        {visible.map(row => {
          const checked = selectedSet.has(row.target.symbol)
          const showCode = row.target.kind === 'stock' || row.target.kind === 'etf'
          return <li key={row.target.symbol} className="batch-row" data-selected={checked || undefined}>
            <div className="batch-row-head">
              <input type="checkbox" aria-label={`选择 ${row.target.name}`} checked={checked}
                onChange={() => toggleRow(row.target.symbol)} />
              <button type="button" className="batch-target" onClick={() => onOpenTarget(row.target)}>
                <span className="stock-name-text">{row.target.name}</span>
                {showCode && <small>{row.target.symbol.slice(2)}</small>}
              </button>
              {showCode && !row.watched && <small className="batch-detached">未关注</small>}
            </div>
            <div className="batch-chips">
              {row.chips.length === 0 ? <small className="batch-empty">未设规则</small>
                : row.chips.map(chip => <span key={chip.id} className="batch-chip" data-enabled={chip.enabled}>
                  <button type="button" className="batch-chip-body"
                    aria-pressed={chip.toggleable ? chip.enabled : undefined}
                    title={chip.toggleable ? (chip.enabled ? '点击暂停' : '点击开启') : '点击编辑'}
                    onClick={() => {
                      setNotice('')
                      if (chip.toggleable) onChange(toggleRuleChip(rules, chip, row.watched))
                      else onOpenTarget(row.target)
                    }}>
                    <span>{chip.label}</span>
                    {chip.value && <strong data-tone={chip.tone}>{chip.value}</strong>}
                  </button>
                  {chip.removable && <button type="button" className="batch-chip-remove"
                    aria-label={`删除 ${row.target.name} ${chip.label}`}
                    title="删除" onClick={() => {
                      setNotice('')
                      onChange(removeRuleChip(rules, chip, row.watched))
                    }}>×</button>}
                </span>)}
            </div>
          </li>
        })}
      </ul>}

    {showDock && <div className="batch-dock">
      {composer === 'batch' && composerPanel}
      <div className="batch-footer">
        <div className="batch-footer-status">
          {selectedRows.length > 0 ? <>
            <strong>已选 {selectedRows.length}</strong>
            <button type="button" onClick={() => { setSelected([]); if (composer === 'batch') setComposer(undefined) }}>取消</button>
          </> : null}
          {notice && <small role="status">{notice}</small>}
        </div>
        {selectedRows.length > 0 && <div className="batch-footer-actions">
          {anyEnabled && <button type="button" onClick={() => {
            onChange(setTargetsEnabled(rules, selectedRows.map(row => row.target), false, watchedSymbols))
            setNotice(`已暂停 ${selectedRows.length} 项`)
          }}>暂停</button>}
          {anyPaused && <button type="button" onClick={() => {
            onChange(setTargetsEnabled(rules, selectedRows.map(row => row.target), true, watchedSymbols))
            setNotice(`已开启 ${selectedRows.length} 项`)
          }}>开启</button>}
          <ConfirmButton question={`清空所选 ${selectedRows.length} 项的全部报警规则？`} confirm="清空" onConfirm={() => {
            onChange(clearTargetsRules(rules, selectedRows.map(row => row.target), watchedSymbols))
            setNotice(`已清空 ${selectedRows.length} 项规则`)
          }}>清空</ConfirmButton>
          <button type="button" className="alert-save" aria-expanded={composer === 'batch'}
            onClick={openBatchComposer}>{composer === 'batch' ? '收起规则' : '批量规则'}</button>
        </div>}
      </div>
    </div>}
  </SettingsDialog>
}
