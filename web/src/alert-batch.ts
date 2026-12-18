import { periods, type BreakoutKind, type Period } from './breakout.ts'
import { breakoutMinutes, type Rule } from './alert-engine.ts'
import { mainlandIndexes } from './index-catalog.ts'
import { isEtfSymbol, type WatchStock } from './stock-catalog.ts'

export const marketTargets = [
  { symbol: '*', name: '主力净流入' },
  { symbol: 'up', name: '上涨家数' },
  { symbol: 'down', name: '下跌家数' },
] as const

export const breakoutColumns = [
  { kind: 'newHigh', label: '新高' },
  { kind: 'newLow', label: '新低' },
] as const
export const columns = [...breakoutColumns, { kind: 'anomaly', label: '异动' }, { kind: 'custom', label: '自定义' }] as const
type Kind = typeof columns[number]['kind']
type Target = { symbol: string; etfName?: string }
export type Cell = Target & { kind: Kind; checked: boolean; partial: boolean; periods?: Period[] }

function columnFor({ kind }: Rule) {
  if (kind === 'etf') return
  if (kind === 'newHigh' || kind === 'newLow' || kind === 'anomaly') return kind
  return 'custom'
}

export function batchGroups(watchlist: WatchStock[], rules: Rule[], anomalies: boolean) {
  const groups = [
    { title: '大盘', targets: marketTargets },
    { title: '指数', targets: mainlandIndexes },
    { title: '个股', targets: watchlist.filter(item => !isEtfSymbol(item.symbol)) },
    { title: 'ETF', targets: watchlist.filter(item => isEtfSymbol(item.symbol)) },
  ]
  return groups.filter(group => group.targets.length).map(({ title, targets }) => ({
    title,
    rows: targets.map(({ symbol, name }) => {
      const saved = rules.filter(rule => rule.symbol === symbol)
      const cells: Cell[] = []
      for (const { kind } of columns) {
        if (kind === 'anomaly' && (title !== '个股' || !anomalies)) continue
        const items = saved.filter(rule => columnFor(rule) === kind)
        if (kind === 'custom' && !items.length) continue
        const checked = items.length ? items.every(rule => rule.enabled) : kind === 'anomaly'
        cells.push({ symbol, etfName: title === 'ETF' ? name : undefined, kind, checked, periods: items[0]?.periods,
          partial: !checked && items.some(rule => rule.enabled) })
      }
      return { symbol, name, cells }
    }),
  }))
}

export function setAlerts(rules: Rule[], targets: (Target & { kind: Kind })[], enabled: boolean) {
  const changes = new Map(targets.map(target => [target.symbol + ':' + target.kind, target]))
  const next: Rule[] = []
  for (const rule of rules) {
    const kind = columnFor(rule)
    const key = rule.symbol + ':' + kind
    if (!changes.has(key) || rule.kind === 'etf') {
      next.push(rule)
      continue
    }
    if (kind !== 'custom') changes.delete(key)
    if (kind === 'anomaly' && enabled && !rule.excludedTypes?.length) continue
    if (!enabled && !rule.periods && (kind === 'newHigh' || kind === 'newLow')) continue
    next.push(rule.enabled === enabled ? rule : { ...rule, enabled })
  }
  for (const { symbol, etfName, kind } of changes.values()) {
    if (kind === 'custom' || (kind === 'anomaly' ? enabled : !enabled)) continue
    next.push({
      id: kind + '-' + symbol, symbol, kind, enabled, threshold: 0, minutes: kind === 'anomaly' ? 1 : breakoutMinutes,
      ...(etfName && { etfName }),
    })
  }
  return next
}

export function togglePeriod(rules: Rule[], target: Target, kind: BreakoutKind, period: Period) {
  const saved = rules.find(rule => rule.symbol === target.symbol && rule.kind === kind)
  const active = saved?.enabled ? saved.periods ?? [1] : []
  const selected = periods.filter(day => active.includes(day) !== (day === period))
  if (!selected.length) return rules.filter(rule => rule !== saved)
  return setAlerts(rules, [{ ...target, kind }], true).map(rule =>
    rule.symbol === target.symbol && rule.kind === kind
      ? { ...rule, periods: selected.at(-1) === 1 ? undefined : selected } : rule)
}
