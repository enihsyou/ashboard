import type { Rule } from './alert-engine'

export const marketTargets = [
  { symbol: '*', name: '主力净流入' },
  { symbol: 'up', name: '上涨家数' },
  { symbol: 'down', name: '下跌家数' },
]

export const breakoutColumns = [
  { kind: 'newHigh', label: '新高' },
  { kind: 'newLow', label: '新低' },
] as const
export const columns = [...breakoutColumns, { kind: 'anomaly', label: '异动' }, { kind: 'custom', label: '自定义' }] as const
type Kind = typeof columns[number]['kind']
type Target = { symbol: string; etfName?: string }

function columnFor({ kind }: Rule) {
  if (kind === 'etf') return
  if (kind === 'newHigh' || kind === 'newLow' || kind === 'anomaly') return kind
  return 'custom'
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
    if (!enabled && (kind === 'newHigh' || kind === 'newLow')) continue
    next.push(rule.enabled === enabled ? rule : { ...rule, enabled })
  }
  for (const { symbol, etfName, kind } of changes.values()) {
    if (kind === 'custom' || (kind === 'anomaly' ? enabled : !enabled)) continue
    next.push({
      id: kind + '-' + symbol, symbol, kind, enabled, threshold: 0, minutes: kind === 'anomaly' ? 1 : 3,
      ...(etfName && { etfName }),
    })
  }
  return next
}
