import { Icon } from '../Icon'
import { useId, useState, type CSSProperties } from 'react'
import { breakoutMinutes, marketAnomalyCooldowns, type MarketAnomalyCooldown } from '../alert-constants'
import { anomalyGroups, anomalyLabels, availableTypes, icons } from '../anomaly-types'
import type { MarketAnomalyAlertConfig } from '../config-transfer'
import type { AlertBook, Rule } from '../alert-book'
import type { SecurityRef } from '../contract'
import { createStore } from '../storage'
import { Switch } from '../Switch'

const validPriorities = new Set<number>(anomalyGroups.map(group => group.priority))
const openGroupsStore = createStore<number[]>({
  key: 'ashboard:anomaly-groups',
  version: 1,
  fallback: [],
  validate: (value): value is number[] => Array.isArray(value) &&
    value.every(item => typeof item === 'number' && validPriorities.has(item)) &&
    new Set(value).size === value.length,
})

function useOpenGroups() {
  const [openGroups, setOpenGroups] = useState(() => openGroupsStore.read())
  function setGroupOpen(priority: number, open: boolean) {
    setOpenGroups(previous => {
      const has = previous.includes(priority)
      if (has === open) return previous
      const next = open ? [...previous, priority] : previous.filter(item => item !== priority)
      openGroupsStore.write(next)
      return next
    })
  }
  return { openGroups, setGroupOpen }
}

const controlIcons = {
  eyeOpen: 'M2 12Q12-2 22 12Q12 26 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  eyeClosed: 'M3 3l18 18M9 5.5Q16 3 22 12l-3 4M5 8l-3 4q5 9 14 6M10 10a3 3 0 0 0 4 4',
  bell: 'M6 9a6 6 0 0 1 12 0c0 5 2 6 2 8H4c0-2 2-3 2-8ZM10 20a2.5 2.5 0 0 0 4 0',
  bellOff: 'M6 9a6 6 0 0 1 12 0c0 5 2 6 2 8H4c0-2 2-3 2-8ZM10 20a2.5 2.5 0 0 0 4 0M3 3l18 18',
}

function cooldownLabel(minutes: MarketAnomalyCooldown) {
  return minutes == null ? '仅首次' : `${minutes} 分钟`
}

function InlineHelp({ id, label, children }: { id: string; label: string; children: string }) {
  return <span className="alert-help"
    onFocus={event => delete event.currentTarget.dataset.dismissed}
    onMouseEnter={event => delete event.currentTarget.dataset.dismissed}>
    <button type="button" aria-label={label + '说明'} aria-describedby={id}
      onClick={event => event.currentTarget.focus()}>?</button>
    <span id={id} role="tooltip">{children}</span>
  </span>
}

export function AnomalyFilter({ hidden, onOpen }: { hidden: string[]; onOpen: () => void }) {
  const count = anomalyLabels.length - hidden.length
  return <button type="button" className="anomaly-filter" aria-haspopup="dialog" onClick={onOpen}>
    异动关注<span>{hidden.length ? `${count} / ${anomalyLabels.length}` : '全部'} ›</span>
  </button>
}

function AnomalyControls({
  watchCount,
  watchTotal,
  onSelectAllWatch,
  broadcastCount,
  broadcastEnabled,
  onSelectAllBroadcast,
}: {
  watchCount: number
  watchTotal: number
  onSelectAllWatch: (selected: boolean) => void
  broadcastCount: number
  broadcastEnabled: boolean
  onSelectAllBroadcast: (selected: boolean) => void
}) {
  const allWatched = watchTotal > 0 && watchCount === watchTotal
  const allBroadcast = watchCount > 0 && broadcastCount === watchCount && !!broadcastEnabled

  return <span className="anomaly-filter-controls">
    <span className="anomaly-control-group">
      <small>关注 <span className="anomaly-count-pair">{watchCount}/{watchTotal}</span></small>
      <button type="button" className="anomaly-icon-action"
        title={allWatched ? '全部隐藏' : '全部关注'}
        aria-label={allWatched ? '全部隐藏' : '全部关注'}
        onClick={() => onSelectAllWatch(!allWatched)}>
        <Icon size={16}><path d={allWatched ? controlIcons.eyeClosed : controlIcons.eyeOpen} /></Icon>
      </button>
    </span>
    <span className="anomaly-control-group">
      <small data-muted={!broadcastEnabled || undefined}>播报 <span className="anomaly-count-single">{broadcastCount}</span></small>
      <button type="button" className="anomaly-icon-action" disabled={watchCount === 0}
        title={allBroadcast ? '全部关闭全市场播报' : '全部开启全市场播报'}
        aria-label={allBroadcast ? '全部关闭全市场播报' : '全部开启全市场播报'}
        onClick={() => onSelectAllBroadcast(!allBroadcast)}>
        <Icon size={16}><path d={allBroadcast ? controlIcons.bellOff : controlIcons.bell} /></Icon>
      </button>
    </span>
  </span>
}

const marketVoices = [
  ['etfVoice', '宽基 ETF 放量播报', '监测规模达到 50 亿元的主要宽基 ETF。3 分钟内至少 3 只开始放量时合并播报。'],
  ['upperBreakVoice', '炸板潮播报', '最近 1 分钟内，至少 10 只不同股票打开涨停。'],
  ['lowerBreakVoice', '翘板潮播报', '最近 1 分钟内，至少 10 只不同股票打开跌停。'],
] as const

export function MarketVoiceEditor({ value, onChange }: {
  value: MarketAnomalyAlertConfig
  onChange: (next: MarketAnomalyAlertConfig) => void
}) {
  const prefix = useId()
  return <div className="market-anomaly-editor">
    {marketVoices.map(([key, label, help]) => {
      const id = prefix + key
      return <div className="alert-anomaly" key={key}>
        <label htmlFor={id}>{label}</label>
        <InlineHelp id={id + '-help'} label={label}>{help + '关闭播报仍保留弹窗和历史。'}</InlineHelp>
        <Switch id={id} aria-describedby={id + '-help'} checked={value[key]}
          onChange={enabled => onChange({ ...value, [key]: enabled })} />
      </div>
    })}
  </div>
}

export function AnomalyPreferenceEditor({
  hidden,
  onChange,
  marketAnomalies,
  onMarketAnomaliesChange,
}: {
  hidden: string[]
  onChange: (hidden: string[]) => void
  marketAnomalies: MarketAnomalyAlertConfig
  onMarketAnomaliesChange: (next: MarketAnomalyAlertConfig) => void
}) {
  const toggleId = useId()
  const cooldownId = useId()
  const typesHelpId = useId()
  const { openGroups, setGroupOpen } = useOpenGroups()
  const visibleCount = anomalyLabels.length - hidden.length
  const visibleLabels = anomalyLabels.filter(label => !hidden.includes(label))
  const broadcastCount = visibleLabels.filter(label => marketAnomalies.types.includes(label)).length
  const cooldownIndex = Math.max(0, marketAnomalyCooldowns.indexOf(marketAnomalies.cooldownMinutes))

  function selectAllWatch(selected: boolean) {
    onChange(selected ? [] : [...anomalyLabels])
  }

  function selectAllBroadcast(selected: boolean) {
    onMarketAnomaliesChange({
      ...marketAnomalies,
      ...(selected && visibleLabels.length > 0 && { enabled: true }),
      types: anomalyLabels.filter(label => hidden.includes(label) ? marketAnomalies.types.includes(label) : selected),
    })
  }

  return <div className="market-anomaly-editor">
    <div className="alert-anomaly">
      <label id={toggleId + '-label'} htmlFor={toggleId}>全市场异动播报</label>
      <InlineHelp id={toggleId + '-help'} label="全市场异动播报">
        本股即时提醒优先，不受全市场冷却限制。其余股票和类型按全市场设置播报。关闭时保留已选类型与冷却时长。
      </InlineHelp>
      <Switch id={toggleId} aria-describedby={toggleId + '-help'} checked={marketAnomalies.enabled}
        onChange={enabled => onMarketAnomaliesChange({ ...marketAnomalies, enabled })} />
    </div>
    <div className="clock-suboptions market-cooldown" role="group" aria-labelledby={toggleId + '-label'}
      data-muted={!marketAnomalies.enabled || undefined}>
      <label htmlFor={cooldownId}>同股同类冷却</label>
      <div className="market-cooldown-track">
        <input id={cooldownId} className="market-cooldown-slider" type="range"
          min={0} max={marketAnomalyCooldowns.length - 1} step={1} value={cooldownIndex}
          aria-valuetext={cooldownLabel(marketAnomalies.cooldownMinutes)}
          style={{
            '--attr-min': 0,
            '--attr-max': marketAnomalyCooldowns.length - 1,
            '--control-value': cooldownIndex,
          } as CSSProperties}
          onChange={event => onMarketAnomaliesChange({
            ...marketAnomalies,
            cooldownMinutes: marketAnomalyCooldowns[Number(event.currentTarget.value)]!,
          })} />
        <div className="market-cooldown-dots" aria-hidden="true">
          {marketAnomalyCooldowns.map((minutes, index) => (
            <span key={minutes ?? 'once'} data-passed={index <= cooldownIndex || undefined} />
          ))}
        </div>
      </div>
      <strong className="market-cooldown-value">{cooldownLabel(marketAnomalies.cooldownMinutes)}</strong>
    </div>
    <div className="market-anomaly-head">
      <span className="market-anomaly-title">
        <strong>异动类型</strong>
        <InlineHelp id={typesHelpId} label="异动类型">
          按播报优先级从高到低排列；眼睛控制列表与自选提醒是否关注，铃铛控制全市场播报。
        </InlineHelp>
      </span>
      <AnomalyControls
        watchCount={visibleCount}
        watchTotal={anomalyLabels.length}
        onSelectAllWatch={selectAllWatch}
        broadcastCount={broadcastCount}
        broadcastEnabled={marketAnomalies.enabled}
        onSelectAllBroadcast={selectAllBroadcast}
      />
    </div>
    {anomalyGroups.map(({ priority, name, options }) => {
      const groupVisible = options.filter(([label]) => !hidden.includes(label)).length
      const groupBroadcast = options.filter(([label]) =>
        !hidden.includes(label) && marketAnomalies.types.includes(label)).length
      return <details className="anomaly-group" key={name}
        open={openGroups.includes(priority)}
        onToggle={event => setGroupOpen(priority, event.currentTarget.open)}>
        <summary>
          <span className="anomaly-group-name">{name}</span>
          <span className="anomaly-group-meta">
            <small>关注 {groupVisible}/{options.length}</small>
            <small data-muted={!marketAnomalies.enabled || !groupBroadcast || undefined}>播报 {groupBroadcast}</small>
          </span>
        </summary>
        <div className="anomaly-options">
          {options.map(([label, icon, description]) => {
            const visible = !hidden.includes(label)
            const marketSelected = marketAnomalies.types.includes(label)
            const marketActive = visible && marketAnomalies.enabled && marketSelected
            const toggleVisible = () => onChange(visible
              ? [...hidden, label] : hidden.filter(item => item !== label))
            function toggleMarketBell() {
              if (!visible) return
              if (marketActive) {
                onMarketAnomaliesChange({
                  ...marketAnomalies,
                  types: marketAnomalies.types.filter(item => item !== label),
                })
                return
              }
              // Turning on a type from the bell also enables the master switch when it was off.
              onMarketAnomaliesChange({
                ...marketAnomalies,
                enabled: true,
                types: marketSelected ? marketAnomalies.types : [...marketAnomalies.types, label],
              })
            }
            return <div className="anomaly-option" data-active={visible || undefined} key={label}>
              <div className="anomaly-option-info">
                <Icon><path d={icons[icon]} /></Icon>
                <span>{label}<small>{description}</small></span>
              </div>
              <div className="anomaly-option-actions">
                <button type="button" className="anomaly-toggle-btn"
                  aria-pressed={visible} aria-label={`${label} 异动关注`}
                  title={visible ? '取消关注该异动类型' : '关注该异动类型'}
                  onClick={toggleVisible}>
                  <Icon size={16}><path d={visible ? controlIcons.eyeOpen : controlIcons.eyeClosed} /></Icon>
                </button>
                <button type="button" className="anomaly-toggle-btn anomaly-market-bell" disabled={!visible}
                  aria-pressed={marketActive} aria-label={`${label} 全市场播报`}
                  title={!visible ? '已隐藏的类型无法开启全市场播报' : marketActive ? '关闭该类型的全市场播报' : '开启该类型的全市场播报'}
                  onClick={toggleMarketBell}>
                  <Icon size={16}><path d={controlIcons.bell} /></Icon>
                </button>
              </div>
            </div>
          })}
        </div>
      </details>
    })}
  </div>
}

export function StockAnomalyEditor({ target, hidden, marketAnomalies, rules, book, onChange }: {
  target: SecurityRef
  hidden: string[]
  marketAnomalies: MarketAnomalyAlertConfig
  rules: Rule[]
  book: AlertBook
  onChange: (rules: Rule[]) => void
}) {
  const toggleId = useId()
  const { openGroups, setGroupOpen } = useOpenGroups()
  const { symbol } = target
  const watched = book.catalog.watched.has(symbol)
  const anomaly = book.anomalies.get(symbol)
  const enabled = anomaly?.enabled ?? watched
  const excluded = anomaly?.excludedTypes ?? []
  const { count, total } = availableTypes(hidden, excluded)

  function update(enabled: boolean, excludedTypes: string[]) {
    const remaining = rules.filter(rule => rule !== anomaly)
    if (enabled !== watched || excludedTypes.length) {
      remaining.push({
        id: anomaly?.id ?? 'anomaly-' + symbol, target, kind: 'anomaly', enabled, excludedTypes, threshold: 0, minutes: breakoutMinutes,
      })
    }
    onChange(remaining)
  }

  function selectAll(selected: boolean) {
    // Keep per-stock preferences for globally hidden types.
    update(enabled, anomalyLabels.filter(label => hidden.includes(label) ? excluded.includes(label) : !selected))
  }

  return <>
    <div className="alert-anomaly">
      <label htmlFor={toggleId}>本股即时提醒</label>
      <InlineHelp id={toggleId + '-help'} label="本股即时提醒">
        选中的类型优先即时提醒，不重复播报。暂停后保留选择，仍可收到全市场播报。
      </InlineHelp>
      <Switch id={toggleId} aria-describedby={toggleId + '-help'} checked={enabled} disabled={!total}
        onChange={checked => update(checked, excluded)} />
    </div>
    <div className="market-anomaly-head">
      <small>{!total ? '所有类型已隐藏' : marketAnomalies.enabled
        ? '全市场播报 · ' + (marketAnomalies.cooldownMinutes == null ? '当日仅首次' : '冷却 ' + cooldownLabel(marketAnomalies.cooldownMinutes))
        : '全市场播报已关闭'}</small>
      <span className="anomaly-control-group">
        <small>已选 {count}/{total}</small>
        <button type="button" disabled={!enabled || !total} onClick={() => selectAll(count !== total)}>
          {count === total ? '全不选' : '全选'}
        </button>
      </span>
    </div>
    {anomalyGroups.map(({ priority, name, options }) => {
      const available = options.filter(([label]) => !hidden.includes(label))
      const selectedCount = available.filter(([label]) => !excluded.includes(label)).length
      return <details className="anomaly-group" key={name}
        open={openGroups.includes(priority)}
        onToggle={event => setGroupOpen(priority, event.currentTarget.open)}>
        <summary>
          <span className="anomaly-group-name">{name}</span>
          <small>{selectedCount}/{available.length}</small>
        </summary>
        <table className="stock-anomaly-table" aria-label={name}>
          <thead><tr><th>异动类型</th><th>全市场</th><th>本股</th><th>本股结果</th></tr></thead>
          <tbody>{options.map(([label, , description]) => {
            const locked = hidden.includes(label)
            const selected = !locked && !excluded.includes(label)
            const market = !locked && marketAnomalies.enabled && marketAnomalies.types.includes(label)
            const immediate = enabled && selected
            return <tr key={label} data-immediate={immediate} data-hidden={locked}>
              <th scope="row" title={description}>{label}</th>
              <td>{market ? '已开' : '—'}</td>
              <td><label><input type="checkbox" aria-label={label + ' 本股即时提醒'} checked={selected}
                disabled={locked || !enabled} onChange={() => update(enabled, selected
                  ? [...excluded, label] : excluded.filter(item => item !== label))} /></label></td>
              <td>{locked ? '已隐藏' : immediate ? '即时提醒' : market ? '全市场播报' : '不提醒'}</td>
            </tr>
          })}</tbody>
        </table>
      </details>
    })}
  </>
}
