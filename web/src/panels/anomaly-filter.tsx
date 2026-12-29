import { copy } from '../copy'
import { Icon } from '../ui/Icon'
import { useId, useState, type CSSProperties } from 'react'
import { RuleBatch } from '../alerts/alert-batch'
import { marketAnomalyCooldowns, type MarketAnomalyCooldown } from '../alerts/alert-constants'
import { anomalyGroups, anomalyLabels, availableTypes, icons, type AnomalyOption } from '../alerts/anomaly-types'
import type { MarketAnomalyAlertConfig } from '../config/config-transfer'
import type { AlertBook, Rule } from '../alerts/alert-book'
import type { SecurityRef } from '../contract'
import { createStore } from '../storage'
import { Switch } from '../ui/Switch'

const validPriorities = new Set<number>(anomalyGroups.map(group => group.priority))
const openGroupsStore = createStore<number[]>({
  key: 'ashboard:anomaly-groups',
  version: 1,
  fallback: [],
  validate: (value): value is number[] =>
    Array.isArray(value) &&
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

const broadcastTitle = '全市场异动播报'

function cooldownLabel(minutes: MarketAnomalyCooldown) {
  return minutes == null ? '每日首次' : `${minutes} 分钟`
}

function InlineHelp({ id, label, children }: { id: string; label: string; children: string }) {
  return (
    <span
      className='alert-help'
      onFocus={event => delete event.currentTarget.dataset.dismissed}
      onMouseEnter={event => delete event.currentTarget.dataset.dismissed}
    >
      <button type='button' aria-label={label + '说明'} aria-describedby={id} onClick={event => event.currentTarget.focus()}>
        ?
      </button>
      <span id={id} role='tooltip'>
        {children}
      </span>
    </span>
  )
}

export function AnomalyFilter({ hidden, onOpen }: { hidden: string[]; onOpen: () => void }) {
  const count = anomalyLabels.length - hidden.length
  return (
    <button type='button' className='anomaly-filter' aria-haspopup='dialog' onClick={onOpen}>
      异动关注<span>{hidden.length ? `${count} / ${anomalyLabels.length}` : '全部'} ›</span>
    </button>
  )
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
  const allBroadcast = watchCount > 0 && broadcastCount === watchCount && broadcastEnabled
  const watchLabel = allWatched ? '全部隐藏' : '全部关注'
  const broadcastLabel = allBroadcast ? '全部关闭全市场播报' : '全部开启全市场播报'

  return (
    <span className='anomaly-filter-controls'>
      <span className='anomaly-control-group'>
        <small>
          关注{' '}
          <span className='anomaly-count-pair'>
            {watchCount}/{watchTotal}
          </span>
        </small>
        <button
          type='button'
          className='anomaly-icon-action'
          title={watchLabel}
          aria-label={watchLabel}
          onClick={() => onSelectAllWatch(!allWatched)}
        >
          <Icon size={16}>
            <path d={allWatched ? controlIcons.eyeClosed : controlIcons.eyeOpen} />
          </Icon>
        </button>
      </span>
      <span className='anomaly-control-group'>
        <small data-muted={!broadcastEnabled || undefined}>
          播报 <span className='anomaly-count-single'>{broadcastCount}</span>
        </small>
        <button
          type='button'
          className='anomaly-icon-action'
          disabled={watchCount === 0}
          title={broadcastLabel}
          aria-label={broadcastLabel}
          onClick={() => onSelectAllBroadcast(!allBroadcast)}
        >
          <Icon size={16}>
            <path d={allBroadcast ? controlIcons.bellOff : controlIcons.bell} />
          </Icon>
        </button>
      </span>
    </span>
  )
}

const marketVoices = [
  ['etfVoice', '宽基 ETF 放量播报', '监测规模达到 50 亿元的主要宽基 ETF。3 分钟内至少 3 只开始放量时合并播报。'],
  ['waveVoice', '开板潮播报', '炸板潮和翘板潮分别统计。1 分钟内打开涨停或打开跌停的股票达到 10 只时播报。'],
] as const

export function MarketVoiceEditor({
  value,
  onChange,
}: {
  value: MarketAnomalyAlertConfig
  onChange: (next: MarketAnomalyAlertConfig) => void
}) {
  const prefix = useId()
  return (
    <div className='market-anomaly-editor market-voices'>
      {marketVoices.map(([key, label, help]) => {
        const id = prefix + key
        return (
          <div className='alert-anomaly' key={key}>
            <label htmlFor={id}>{label}</label>
            <InlineHelp id={id + '-help'} label={label}>
              {help + '关闭播报仍保留弹窗和历史。'}
            </InlineHelp>
            <Switch
              id={id}
              aria-describedby={id + '-help'}
              checked={value[key]}
              onChange={enabled => onChange({ ...value, [key]: enabled })}
            />
          </div>
        )
      })}
    </div>
  )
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
      types: anomalyLabels.filter(label => (hidden.includes(label) ? marketAnomalies.types.includes(label) : selected)),
    })
  }

  function toggleWatch(label: string) {
    onChange(hidden.includes(label) ? hidden.filter(item => item !== label) : [...hidden, label])
  }

  function toggleBroadcast(label: string) {
    const { enabled, types } = marketAnomalies
    const selected = types.includes(label)
    if (enabled && selected) {
      onMarketAnomaliesChange({ ...marketAnomalies, types: types.filter(item => item !== label) })
      return
    }
    // A selected bell can be silent while the master switch is off.
    onMarketAnomaliesChange({ ...marketAnomalies, enabled: true, types: selected ? types : [...types, label] })
  }

  function renderOption([label, icon, description]: AnomalyOption) {
    const visible = !hidden.includes(label)
    const marketActive = visible && marketAnomalies.enabled && marketAnomalies.types.includes(label)
    const title = marketActive ? '关闭该类型的全市场播报' : '开启该类型的全市场播报'
    return (
      <div className='anomaly-option' data-active={visible || undefined} key={label}>
        <div className='anomaly-option-info'>
          <Icon>
            <path d={icons[icon]} />
          </Icon>
          <span>
            {label}
            <small>{description}</small>
          </span>
        </div>
        <div className='anomaly-option-actions'>
          <button
            type='button'
            className='anomaly-toggle-btn'
            aria-pressed={visible}
            aria-label={`${label} 异动关注`}
            title={visible ? '取消关注该异动类型' : '关注该异动类型'}
            onClick={() => toggleWatch(label)}
          >
            <Icon size={16}>
              <path d={visible ? controlIcons.eyeOpen : controlIcons.eyeClosed} />
            </Icon>
          </button>
          <button
            type='button'
            className='anomaly-toggle-btn anomaly-market-bell'
            disabled={!visible}
            aria-pressed={marketActive}
            aria-label={`${label} 全市场播报`}
            title={visible ? title : '已隐藏的类型无法开启全市场播报'}
            onClick={() => toggleBroadcast(label)}
          >
            <Icon size={16}>
              <path d={controlIcons.bell} />
            </Icon>
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className='market-anomaly-editor'>
      <div className='alert-anomaly'>
        <label id={toggleId + '-label'} htmlFor={toggleId}>
          {broadcastTitle}
        </label>
        <InlineHelp id={toggleId + '-help'} label={broadcastTitle}>
          {`${copy.stockReminder}优先，不受全市场冷却限制。其余股票和类型按全市场设置播报。关闭时保留已选类型与冷却时长。`}
        </InlineHelp>
        <Switch
          id={toggleId}
          aria-describedby={toggleId + '-help'}
          checked={marketAnomalies.enabled}
          onChange={enabled => onMarketAnomaliesChange({ ...marketAnomalies, enabled })}
        />
      </div>
      <div
        className='clock-suboptions market-cooldown'
        role='group'
        aria-labelledby={toggleId + '-label'}
        data-muted={!marketAnomalies.enabled || undefined}
      >
        <label htmlFor={cooldownId}>同股同类冷却</label>
        <div className='market-cooldown-track'>
          <input
            id={cooldownId}
            className='market-cooldown-slider'
            type='range'
            min={0}
            max={marketAnomalyCooldowns.length - 1}
            step={1}
            value={cooldownIndex}
            aria-valuetext={cooldownLabel(marketAnomalies.cooldownMinutes)}
            style={
              {
                '--attr-min': 0,
                '--attr-max': marketAnomalyCooldowns.length - 1,
                '--control-value': cooldownIndex,
              } as CSSProperties
            }
            onChange={event =>
              onMarketAnomaliesChange({
                ...marketAnomalies,
                cooldownMinutes: marketAnomalyCooldowns[Number(event.currentTarget.value)]!,
              })
            }
          />
          <div className='market-cooldown-dots' aria-hidden='true'>
            {marketAnomalyCooldowns.map((minutes, index) => (
              <span key={minutes ?? 'once'} data-passed={index <= cooldownIndex || undefined} />
            ))}
          </div>
        </div>
        <strong className='market-cooldown-value'>{cooldownLabel(marketAnomalies.cooldownMinutes)}</strong>
      </div>
      <div className='market-anomaly-head'>
        <span className='market-anomaly-title'>
          <strong>{copy.anomalyTypes}</strong>
          <InlineHelp id={typesHelpId} label={copy.anomalyTypes}>
            按播报优先级从高到低排列；眼睛控制列表与自选提醒是否关注，铃铛控制全市场播报。
          </InlineHelp>
        </span>
        <AnomalyControls
          watchCount={visibleLabels.length}
          watchTotal={anomalyLabels.length}
          onSelectAllWatch={selectAllWatch}
          broadcastCount={broadcastCount}
          broadcastEnabled={marketAnomalies.enabled}
          onSelectAllBroadcast={selectAllBroadcast}
        />
      </div>
      {anomalyGroups.map(({ priority, name, options }) => {
        const groupVisible = options.filter(([label]) => !hidden.includes(label)).length
        const groupBroadcast = options.filter(([label]) => !hidden.includes(label) && marketAnomalies.types.includes(label)).length
        return (
          <details
            className='anomaly-group'
            key={name}
            open={openGroups.includes(priority)}
            onToggle={event => setGroupOpen(priority, event.currentTarget.open)}
          >
            <summary>
              <span className='anomaly-group-name'>{name}</span>
              <span className='anomaly-group-meta'>
                <small>
                  关注 {groupVisible}/{options.length}
                </small>
                <small data-muted={!marketAnomalies.enabled || !groupBroadcast || undefined}>播报 {groupBroadcast}</small>
              </span>
            </summary>
            <div className='anomaly-options'>{options.map(renderOption)}</div>
          </details>
        )
      })}
    </div>
  )
}

export function StockAnomalyEditor({
  target,
  hidden,
  marketAnomalies,
  book,
  onChange,
}: {
  target: SecurityRef
  hidden: string[]
  marketAnomalies: MarketAnomalyAlertConfig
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
    onChange(RuleBatch.selected(book, [target]).setAnomaly({ enabled, excludedTypes }))
  }

  function selectAll(selected: boolean) {
    // Keep per-stock preferences for globally hidden types.
    update(
      enabled,
      anomalyLabels.filter(label => (hidden.includes(label) ? excluded.includes(label) : !selected)),
    )
  }

  function toggleType(label: string) {
    const next = excluded.includes(label) ? excluded.filter(item => item !== label) : [...excluded, label]
    update(enabled, next)
  }

  function renderRow([label, , description]: AnomalyOption) {
    const locked = hidden.includes(label)
    const selected = !locked && !excluded.includes(label)
    const market = !locked && marketAnomalies.enabled && marketAnomalies.types.includes(label)
    const immediate = enabled && selected
    const result = locked ? '已隐藏' : immediate ? '即时提醒' : market ? '全市场播报' : '不提醒'
    return (
      <tr key={label} data-immediate={immediate} data-hidden={locked}>
        <th scope='row' title={description}>
          {label}
        </th>
        <td>{market ? '已开' : '—'}</td>
        <td>
          <label>
            <input
              type='checkbox'
              aria-label={`${label} ${copy.stockReminder}`}
              checked={selected}
              disabled={locked || !enabled}
              onChange={() => toggleType(label)}
            />
          </label>
        </td>
        <td>{result}</td>
      </tr>
    )
  }

  function marketStatus() {
    if (!total) return '所有类型已隐藏'
    if (!marketAnomalies.enabled) return '全市场播报已关闭'
    const minutes = marketAnomalies.cooldownMinutes
    return `全市场播报 · ${minutes == null ? '' : '冷却 '}${cooldownLabel(minutes)}`
  }

  return (
    <>
      <div className='alert-anomaly'>
        <label htmlFor={toggleId}>{copy.stockReminder}</label>
        <InlineHelp id={toggleId + '-help'} label={copy.stockReminder}>
          选中的类型优先即时提醒，不重复播报。暂停后保留选择，仍可收到全市场播报。
        </InlineHelp>
        <Switch
          id={toggleId}
          aria-describedby={toggleId + '-help'}
          checked={enabled}
          disabled={!total}
          onChange={checked => update(checked, excluded)}
        />
      </div>
      <div className='market-anomaly-head'>
        <small>{marketStatus()}</small>
        <span className='anomaly-control-group'>
          <small>
            已选 {count}/{total}
          </small>
          <button type='button' disabled={!enabled || !total} onClick={() => selectAll(count !== total)}>
            {count === total ? '全不选' : '全选'}
          </button>
        </span>
      </div>
      {anomalyGroups.map(({ priority, name, options }) => {
        const available = options.filter(([label]) => !hidden.includes(label))
        const selectedCount = available.filter(([label]) => !excluded.includes(label)).length
        return (
          <details
            className='anomaly-group'
            key={name}
            open={openGroups.includes(priority)}
            onToggle={event => setGroupOpen(priority, event.currentTarget.open)}
          >
            <summary>
              <span className='anomaly-group-name'>{name}</span>
              <small>
                {selectedCount}/{available.length}
              </small>
            </summary>
            <table className='stock-anomaly-table' aria-label={name}>
              <thead>
                <tr>
                  <th>{copy.anomalyTypes}</th>
                  <th>全市场</th>
                  <th>本股</th>
                  <th>本股结果</th>
                </tr>
              </thead>
              <tbody>{options.map(renderRow)}</tbody>
            </table>
          </details>
        )
      })}
    </>
  )
}
