import type { SecurityRef } from '../contract'
import { breadthLabels, panels } from '../copy.ts'
import { mainlandIndexes } from '../market/index-catalog.ts'
import { isObject } from '../storage.ts'

export const marketTargets = [
  { symbol: 'funding', name: panels.funding, kind: 'funding' },
  { symbol: 'breadth', name: breadthLabels.counts, kind: 'breadth' },
] as const
export const indexTargets = mainlandIndexes.map(({ symbol, name }) => ({ symbol, name, kind: 'index' as const }))
const fixedTargets = [...marketTargets, ...indexTargets]
export type Target = SecurityRef | (typeof fixedTargets)[number]

export const targetScopes = [
  { key: 'market', title: '大盘' },
  { key: 'index', title: '指数' },
  { key: 'stock', title: '个股' },
  { key: 'etf', title: 'ETF' },
] as const
export type TargetScope = (typeof targetScopes)[number]['key']

export function targetScope({ kind }: Target): TargetScope {
  if (kind === 'funding' || kind === 'breadth') return 'market'
  return kind
}

export function capabilities(target: Target | TargetScope) {
  const scope = typeof target === 'string' ? target : targetScope(target)
  return {
    supportsAnomaly: scope === 'stock',
    supportsDailyBreakout: scope !== 'market',
  }
}
export type TargetCapabilities = ReturnType<typeof capabilities>

/** 从已知标的中筛出股票和 ETF。校验外部传入的数据用 isSecurity。 */
export function isSecurityTarget(target: Target): target is SecurityRef {
  return target.kind === 'stock' || target.kind === 'etf'
}

// Validate the declared kind at the import boundary, never infer it from a symbol.
const stockCode = /^(?:sh(?:60|68)\d{4}|sz(?:00|30)\d{4})$/
const etfCode = /^(?:sh5[123568]\d{4}|sz15[89]\d{3})$/

/** 校验导入的证券引用，要求仅有名称、代码和类型，且代码与声明的类型一致。 */
export function isSecurity(value: unknown): value is SecurityRef {
  if (
    !isObject(value) ||
    Object.keys(value).length !== 3 ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    typeof value.symbol !== 'string'
  )
    return false
  return value.kind === 'stock' ? stockCode.test(value.symbol) : value.kind === 'etf' && etfCode.test(value.symbol)
}

/** 按类型和代码查找配置中的固定标的，使用当前目录的名称。 */
export function fixedTarget(value: unknown) {
  if (!isObject(value) || Object.keys(value).length !== 3 || typeof value.name !== 'string' || !value.name.trim()) return
  return fixedTargets.find(t => t.symbol === value.symbol && t.kind === value.kind)
}

export function isTarget(value: unknown): value is Target {
  return isSecurity(value) || fixedTarget(value) !== undefined
}

/** 合并自选与规则引用的证券，同代码优先用自选信息。只操作自选时遍历 watched。 */
export class TargetCatalog {
  readonly watched = new Map<string, SecurityRef>()
  readonly securities = new Map<string, SecurityRef>()
  readonly index = indexTargets
  readonly market = marketTargets
  readonly stock: SecurityRef[] = []
  readonly etf: SecurityRef[] = []

  constructor(watchlist: SecurityRef[], rules: { target: Target }[]) {
    for (const item of watchlist) {
      this.watched.set(item.symbol, item)
      this.securities.set(item.symbol, item)
    }
    for (const { target } of rules) {
      if (isSecurityTarget(target) && !this.securities.has(target.symbol)) this.securities.set(target.symbol, target)
    }
    for (const item of this.securities.values()) this[item.kind].push(item)
  }
}
