import type { SecurityRef } from './contract'
import { mainlandIndexes } from './index-catalog.ts'
import { isObject } from './storage.ts'

export const marketTargets = [
  { symbol: 'funding', name: '主力净流入', kind: 'funding' },
  { symbol: 'up', name: '上涨家数', kind: 'breadth' },
  { symbol: 'down', name: '下跌家数', kind: 'breadth' },
] as const
export const breadthFlip = { symbol: 'breadth', name: '涨跌家数', kind: 'breadth' } as const
export const indexTargets = mainlandIndexes.map(({ symbol, name }) => ({ symbol, name, kind: 'index' as const }))
const fixedTargets = [...marketTargets, breadthFlip, ...indexTargets]
export type Target = SecurityRef | typeof fixedTargets[number]

export function capabilities({ kind }: Target) {
  return {
    supportsAnomaly: kind === 'stock',
    supportsEtfVolume: kind === 'etf',
    supportsDailyBreakout: kind !== 'funding' && kind !== 'breadth',
  }
}

export function isSecurityTarget(target: Target): target is SecurityRef {
  return target.kind === 'stock' || target.kind === 'etf'
}

// Validate the declared kind at the import boundary, never infer it from a symbol.
const stockCode = /^(?:sh(?:60|68)\d{4}|sz(?:00|30)\d{4})$/
const etfCode = /^(?:sh5[123568]\d{4}|sz15[89]\d{3})$/

export function isSecurity(value: unknown): value is SecurityRef {
  if (!isObject(value) || Object.keys(value).length !== 3 || typeof value.name !== 'string' ||
      !value.name.trim() || typeof value.symbol !== 'string') return false
  return value.kind === 'stock' ? stockCode.test(value.symbol) : value.kind === 'etf' && etfCode.test(value.symbol)
}

export function isTarget(value: unknown): value is Target {
  return isSecurity(value) || (isObject(value) && Object.keys(value).length === 3 &&
    fixedTargets.some(t => t.symbol === value.symbol && t.kind === value.kind && t.name === value.name))
}

export class TargetCatalog {
  readonly watched = new Map<string, SecurityRef>()
  readonly securities = new Map<string, SecurityRef>()
  readonly indexes = indexTargets
  readonly market = marketTargets

  constructor(watchlist: SecurityRef[], rules: { target: Target }[]) {
    for (const item of watchlist) {
      this.watched.set(item.symbol, item)
      this.securities.set(item.symbol, item)
    }
    for (const { target } of rules) {
      if (isSecurityTarget(target) && !this.securities.has(target.symbol)) this.securities.set(target.symbol, target)
    }
  }
}
