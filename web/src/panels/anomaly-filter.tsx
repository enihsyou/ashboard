import { Icon } from '../Icon'
import { useId, useState, type CSSProperties } from 'react'
import { marketAnomalyCooldowns, type MarketAnomalyCooldown } from '../alert-constants'
import { anomalyGroups, anomalyLabels, availableTypes, icons } from '../anomaly-types'
import type { MarketAnomalyAlertConfig } from '../config-transfer'
import { SettingsDialog } from '../SettingsDialog'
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
  broadcastCount?: number
  broadcastEnabled?: boolean
  onSelectAllBroadcast?: (selected: boolean) => void
}) {
  const hasBroadcast = broadcastCount !== undefined && !!onSelectAllBroadcast
  const allWatched = watchTotal > 0 && watchCount === watchTotal
  const allBroadcast = hasBroadcast && watchCount > 0 && broadcastCount === watchCount && !!broadcastEnabled

  return <span className="anomaly-filter-controls">
    <span className="anomaly-control-group">
      <small>{hasBroadcast ? '关注' : '已选'} <span className="anomaly-count-pair">{watchCount}/{watchTotal}</span></small>
      <button type="button" className="anomaly-icon-action"
        title={hasBroadcast ? (allWatched ? '全部隐藏' : '全部关注') : (allWatched ? '全不选' : '全选')}
        aria-label={hasBroadcast ? (allWatched ? '全部隐藏' : '全部关注') : (allWatched ? '全不选' : '全选')}
        onClick={() => onSelectAllWatch(!allWatched)}>
        <Icon size={16}><path d={hasBroadcast
          ? (allWatched ? controlIcons.eyeClosed : controlIcons.eyeOpen)
          : (allWatched ? controlIcons.bellOff : controlIcons.bell)} /></Icon>
      </button>
    </span>
    {hasBroadcast && <span className="anomaly-control-group">
      <small data-muted={!broadcastEnabled || undefined}>播报 <span className="anomaly-count-single">{broadcastCount}</span></small>
      <button type="button" className="anomaly-icon-action" disabled={watchCount === 0}
        title={allBroadcast ? '全部关闭全市场播报' : '全部开启全市场播报'}
        aria-label={allBroadcast ? '全部关闭全市场播报' : '全部开启全市场播报'}
        onClick={() => onSelectAllBroadcast(!allBroadcast)}>
        <Icon size={16}><path d={allBroadcast ? controlIcons.bellOff : controlIcons.bell} /></Icon>
      </button>
    </span>}
  </span>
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
  const etfId = useId()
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
        开启后，非自选股触发所选异动时也会提醒；自选股仍按原规则即时播报，不受冷却影响。关闭时保留已选类型与冷却时长。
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
    <div className="alert-anomaly">
      <label htmlFor={etfId}>宽基 ETF 放量播报</label>
      <InlineHelp id={etfId + '-help'} label="宽基 ETF 放量播报">
        规模达到 50 亿元的主要宽基 ETF 每段放量逐只播报一次。关闭后，成交额图仍会标出放量区间。
      </InlineHelp>
      <Switch id={etfId} aria-describedby={etfId + '-help'} checked={marketAnomalies.etfVoice}
        onChange={etfVoice => onMarketAnomaliesChange({ ...marketAnomalies, etfVoice })} />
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

export function AnomalyTypeDialog({ hidden, onChange, stock, disabled = [], onClose }: {
  hidden: string[]
  onChange: (hidden: string[]) => void
  stock: { symbol: string; name: string }
  disabled?: string[]
  onClose: () => void
}) {
  const { count, total } = availableTypes(disabled, hidden)
  const { openGroups, setGroupOpen } = useOpenGroups()

  function selectAll(selected: boolean) {
    // Bulk changes leave the stock's choices for globally disabled types intact.
    onChange(anomalyLabels.filter(label => disabled.includes(label) ? hidden.includes(label) : !selected))
  }

  return <SettingsDialog title="个股异动提醒" onClose={onClose}
    controls={<AnomalyControls watchCount={count} watchTotal={total} onSelectAllWatch={selectAll} />}>
    <strong className="stock-name-text">{stock.name} · {stock.symbol.slice(2)}</strong>
    {disabled.length > 0 && <p><small>灰色类型已在「异动关注」中隐藏</small></p>}
    {anomalyGroups.map(({ priority, name, options }) => {
      const groupAvailable = options.filter(([label]) => !disabled.includes(label))
      const groupSelected = groupAvailable.filter(([label]) => !hidden.includes(label)).length
      return <details className="anomaly-group" key={name}
        open={openGroups.includes(priority)}
        onToggle={event => setGroupOpen(priority, event.currentTarget.open)}>
        <summary>
          <span className="anomaly-group-name">{name}</span>
          <span className="anomaly-group-meta">
            <small>{groupSelected}/{groupAvailable.length}</small>
          </span>
        </summary>
        <div className="anomaly-options">
          {options.map(([label, icon, description]) => {
            const locked = disabled.includes(label)
            const selected = !locked && !hidden.includes(label)
            const toggleStock = () => onChange(selected
              ? [...hidden, label] : hidden.filter(item => item !== label))
            return <div className="anomaly-option" data-active={selected || undefined} data-disabled={locked || undefined} key={label}>
              <div className="anomaly-option-info">
                <Icon><path d={icons[icon]} /></Icon>
                <span>{label}<small>{description}</small></span>
              </div>
              <div className="anomaly-option-actions">
                <button type="button" className="anomaly-toggle-btn anomaly-market-bell" disabled={locked}
                  aria-pressed={selected} aria-label={`${label} 个股异动提醒`}
                  title={locked ? '已在「异动关注」中隐藏' : selected ? '关闭该异动提醒' : '开启该异动提醒'}
                  onClick={toggleStock}>
                  <Icon size={16}><path d={controlIcons.bell} /></Icon>
                </button>
              </div>
            </div>
          })}
        </div>
      </details>
    })}
  </SettingsDialog>
}
