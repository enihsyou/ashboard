import { normalizeRules, type Rule } from './alert-engine.ts'
import { anomalyLabels } from './anomaly-types.ts'
import { copy } from './copy.ts'
import { mainlandIndexes } from './index-catalog.ts'
import type { Layout, Theme } from './panels/market-header'
import { isEtfSymbol, type WatchStock } from './stock-catalog.ts'

export type Config = {
  theme: Theme
  layout: Layout
  watchlist: WatchStock[]
  hiddenAnomalies: string[]
  rules: Rule[]
  speech: { voice: boolean; speed: number }
  stockIndicators: { ma: boolean; bbi: boolean }
}

export function serializeConfig(config: Partial<Config>): string {
  return JSON.stringify({ version: 1, ...config }, null, 2)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Match the stock and alert endpoints' STOCK_SYMBOL.
function isStockSymbol(value: unknown): value is string {
  return typeof value === 'string' && /^(?:sh(?:60|68)\d{4}|sz(?:00|30)\d{4})$/.test(value)
}

function isStock(value: unknown): value is WatchStock {
  return isObject(value) && (isStockSymbol(value.symbol) || (typeof value.symbol === 'string' && isEtfSymbol(value.symbol))) &&
    nonEmpty(value.name) &&
    (value.addedAt === undefined || (typeof value.addedAt === 'string' && Number.isFinite(Date.parse(value.addedAt))))
}

function isAnomalyList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(label => anomalyLabels.includes(label)) &&
    new Set(value).size === value.length
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim()
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isRule(value: unknown): value is Rule {
  if (!isObject(value)) return false
  const { id, kind, symbol, threshold, minutes, enabled, multiplier, excludedTypes } = value
  if (value.stockName !== undefined && (!isStockSymbol(symbol) || !nonEmpty(value.stockName))) return false
  if (!nonEmpty(id) || !finite(threshold)) return false
  if (!finite(minutes) || !Number.isInteger(minutes) || minutes < 1 || minutes > 60) return false
  if (kind !== 'etf' && typeof enabled !== 'boolean') return false
  if (kind === 'anomaly') {
    return isStockSymbol(symbol) && threshold >= 0 &&
      (excludedTypes === undefined || isAnomalyList(excludedTypes))
  }
  const extreme = kind === 'newHigh' || kind === 'newLow'
  if (extreme && (symbol === '*' || symbol === 'up' || symbol === 'down')) return true
  if (!extreme && threshold <= 0) return false
  if (kind === 'etf') {
    return typeof symbol === 'string' && /^(sh|sz)\d{6}$/.test(symbol) &&
      nonEmpty(value.name) && finite(multiplier) && multiplier > 0
  }
  if (kind === 'flow') return symbol === '*'
  return typeof kind === 'string' && ['newHigh', 'newLow', 'rise', 'fall', 'gain', 'loss', 'above', 'below'].includes(kind) &&
    (value.etfName !== undefined
      ? nonEmpty(value.etfName) && typeof symbol === 'string' && isEtfSymbol(symbol)
      : isStockSymbol(symbol) || mainlandIndexes.some(index => index.symbol === symbol))
}

function uniqueList<T>(value: unknown, valid: (item: unknown) => item is T, key: (item: T) => string, error: string): T[] {
  if (!Array.isArray(value) || !value.every(valid) || new Set(value.map(key)).size !== value.length) {
    throw new Error(error)
  }
  return value
}

function parseRules(value: unknown) {
  const rules = uniqueList(value, isRule, rule => rule.id, '报警规则格式有误或编号重复')
  const seen = { anomaly: new Set<string>(), etf: new Set<string>() }
  for (const { kind, symbol } of rules) {
    if (kind !== 'anomaly' && kind !== 'etf') continue
    if (seen[kind].has(symbol)) {
      throw new Error(kind === 'anomaly' ? '同一只股票的异动报警规则重复' : '同一只 ETF 的放量规则重复')
    }
    seen[kind].add(symbol)
  }
  return normalizeRules(rules)
}

export function parseConfig(text: string): Partial<Config> {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('请输入有效的 JSON 配置文本')
  }
  if (!isObject(data) || data.version !== 1) throw new Error('配置格式或版本不支持')

  const { theme, layout, watchlist, hiddenAnomalies, rules, speech, stockIndicators } = data
  const config: Partial<Config> = {}
  if (theme !== undefined) {
    if (typeof theme !== 'string' || !Object.hasOwn(copy.controls.themes, theme)) throw new Error('主题无效')
    config.theme = theme as Theme
  }
  if (layout !== undefined) {
    if (typeof layout !== 'string' || !Object.hasOwn(copy.controls.modes, layout)) throw new Error('布局无效')
    config.layout = layout as Layout
  }
  if (watchlist !== undefined) {
    config.watchlist = uniqueList(watchlist, isStock, stock => stock.symbol, '自选关注格式有误或代码重复')
  }
  if (hiddenAnomalies !== undefined) {
    if (!isAnomalyList(hiddenAnomalies)) throw new Error('异动类型无效或重复')
    config.hiddenAnomalies = hiddenAnomalies
  }
  if (rules !== undefined) config.rules = parseRules(rules)
  if (speech !== undefined) {
    if (!isObject(speech) || typeof speech.voice !== 'boolean' ||
        typeof speech.speed !== 'number' || speech.speed < .75 || speech.speed > 2.5) throw new Error('语音播报设置无效')
    config.speech = { voice: speech.voice, speed: speech.speed }
  }
  if (stockIndicators !== undefined) {
    if (!isObject(stockIndicators) || typeof stockIndicators.ma !== 'boolean' ||
        typeof stockIndicators.bbi !== 'boolean') throw new Error('个股指标设置无效')
    config.stockIndicators = { ma: stockIndicators.ma, bbi: stockIndicators.bbi }
  }
  if (!Object.keys(config).length) throw new Error('未找到可导入的配置')
  return config
}

export const configLabels = {
  theme: '主题', layout: '布局', watchlist: '自选关注', hiddenAnomalies: '异动类型', rules: '报警规则',
  speech: '语音播报', stockIndicators: '个股指标',
}
export type Module = keyof Config
export const configModules = Object.keys(configLabels) as Module[]
export const sharedModules: Module[] = ['watchlist', 'hiddenAnomalies', 'rules', 'stockIndicators']

export function receivedConfig(text: string, allowed: Module[]): Partial<Config> {
  const config = parseConfig(text)
  return Object.fromEntries(Object.entries(config).filter(([key]) => allowed.includes(key as Module)))
}
