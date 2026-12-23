import { AlertBook, ruleKinds, ruleSpecs, type Rule, type RuleKind } from './alert-book.ts'
import { breakoutMinutes } from './alert-constants.ts'
import { periods, type BreakoutKind, type Period } from './breakout.ts'
import { breadthFlip, type Target } from './target-catalog.ts'

type Toggle = { [K in RuleKind]: typeof ruleSpecs[K]['batch'] extends 'toggle' ? K : never }[RuleKind]
type Kind = Toggle | 'custom'
const toggles = ruleKinds.filter((kind): kind is Toggle => ruleSpecs[kind].batch === 'toggle')
  .map(kind => ({ kind, label: ruleSpecs[kind].label }))
export const breakoutColumns = toggles.filter((item): item is { kind: BreakoutKind; label: string } =>
  ruleSpecs[item.kind].daily)
export const columns = [...toggles, { kind: 'custom', label: '自定义' }] as const
type Selection = { target: Target; kind: Kind }
export type Cell = Selection & { checked: boolean; partial: boolean; periods?: Period[]; rowSpan?: number; label?: string }

function columnFor({ kind }: Rule) {
  const batch = ruleSpecs[kind].batch
  return batch === 'toggle' ? kind : batch
}

export function batchGroups(book: AlertBook, anomalies: boolean) {
  const { catalog, bySymbol } = book
  const watched = [...catalog.watched.values()]
  const groups = [
    { title: '大盘', targets: catalog.market },
    { title: '指数', targets: catalog.indexes },
    { title: '个股', targets: watched.filter(item => item.kind === 'stock') },
    { title: 'ETF', targets: watched.filter(item => item.kind === 'etf') },
  ]
  return groups.filter(group => group.targets.length).map(({ title, targets }) => ({
    title,
    rows: targets.map(row => {
      const cells: Cell[] = []
      for (const { kind } of columns) {
        if (kind === 'anomaly' && !anomalies) continue
        const shared = kind === 'flip' && row.symbol === 'up'
        const target = shared ? breadthFlip : row
        if (kind !== 'custom' && !ruleSpecs[kind].supports(target)) continue
        const items = bySymbol.get(target.symbol)?.filter(rule => columnFor(rule) === kind) ?? []
        if (kind === 'custom' && !items.length) continue
        const checked = items.length ? items.every(rule => rule.enabled) : kind === 'anomaly'
        cells.push({ target, kind, checked, periods: items[0]?.periods,
          ...(shared && { rowSpan: 2, label: target.name }),
          partial: !checked && items.some(rule => rule.enabled) })
      }
      return { symbol: row.symbol, name: row.name, cells }
    }),
  }))
}

export function setAlerts(rules: Rule[], targets: Selection[], enabled: boolean) {
  const changes = new Map(targets.map(item => [item.target.symbol + ':' + item.kind, item]))
  const next: Rule[] = []
  for (const rule of rules) {
    const kind = columnFor(rule)
    const key = rule.target.symbol + ':' + kind
    if (!changes.has(key) || rule.kind === 'etf') {
      next.push(rule)
      continue
    }
    if (kind !== 'custom') changes.delete(key)
    if (kind === 'anomaly' && enabled && !rule.excludedTypes?.length) continue
    if (!enabled && kind !== 'custom' && kind !== 'anomaly' && !rule.periods) continue
    next.push(rule.enabled === enabled ? rule : { ...rule, enabled })
  }
  for (const { target, kind } of changes.values()) {
    if (kind === 'custom' || (kind === 'anomaly' ? enabled : !enabled)) continue
    next.push({ id: kind + '-' + target.symbol, target, kind, enabled, threshold: 0, minutes: breakoutMinutes })
  }
  return next
}

export function togglePeriod(rules: Rule[], target: Target, kind: BreakoutKind, period: Period) {
  const saved = rules.find(rule => rule.target.symbol === target.symbol && rule.kind === kind)
  const active = saved?.enabled ? saved.periods ?? [1] : []
  const selected = periods.filter(day => active.includes(day) !== (day === period))
  if (!selected.length) return rules.filter(rule => rule !== saved)
  return setAlerts(rules, [{ target, kind }], true).map(rule =>
    rule.target.symbol === target.symbol && rule.kind === kind
      ? { ...rule, periods: selected.at(-1) === 1 ? undefined : selected } : rule)
}
