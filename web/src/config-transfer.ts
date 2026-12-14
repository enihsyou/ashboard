import { normalizeRules, type Rule } from './alert-engine.ts'
import { anomalyLabels } from './anomaly-types.ts'
import { copy } from './copy.ts'
import { mainlandIndexes } from './index-catalog.ts'
import type { Layout, Theme } from './panels/market-header'
import type { WatchStock } from './stock-catalog'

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
  return isObject(value) && isStockSymbol(value.symbol) &&
    typeof value.name === 'string' && value.name.trim() !== '' &&
    (value.addedAt === undefined || (typeof value.addedAt === 'string' && Number.isFinite(Date.parse(value.addedAt))))
}

function isAnomalyList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(label => anomalyLabels.includes(label)) &&
    new Set(value).size === value.length
}

function isRule(value: unknown): value is Rule {
  if (!isObject(value)) return false
  const { id, kind, symbol, threshold, minutes, enabled } = value
  if (typeof id !== 'string' || !id.trim() || (kind !== 'etf' && typeof enabled !== 'boolean') ||
      typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 60 ||
      typeof threshold !== 'number' || !Number.isFinite(threshold)) return false

  if (kind === 'anomaly') return isStockSymbol(symbol) && threshold >= 0 &&
    (value.excludedTypes === undefined || isAnomalyList(value.excludedTypes))
  if (threshold <= 0) return false
  if (kind === 'etf') return typeof symbol === 'string' && /^(sh|sz)\d{6}$/.test(symbol) &&
    typeof value.name === 'string' && !!value.name.trim() &&
    typeof value.multiplier === 'number' && Number.isFinite(value.multiplier) && value.multiplier > 0
  if (kind === 'flow') return symbol === '*'
  return typeof kind === 'string' && ['rise', 'fall', 'gain', 'loss', 'above', 'below'].includes(kind) &&
    (isStockSymbol(symbol) || mainlandIndexes.some(index => index.symbol === symbol))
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
    if (!Array.isArray(watchlist) || !watchlist.every(isStock) ||
        new Set(watchlist.map(stock => stock.symbol)).size !== watchlist.length) throw new Error('自选股格式有误或代码重复')
    config.watchlist = watchlist
  }
  if (hiddenAnomalies !== undefined) {
    if (!isAnomalyList(hiddenAnomalies)) throw new Error('异动类型无效或重复')
    config.hiddenAnomalies = hiddenAnomalies
  }
  if (rules !== undefined) {
    if (!Array.isArray(rules) || !rules.every(isRule) ||
        new Set(rules.map(rule => rule.id)).size !== rules.length) throw new Error('报警规则格式有误或编号重复')
    const symbols = rules.filter(rule => rule.kind === 'anomaly').map(rule => rule.symbol)
    if (new Set(symbols).size !== symbols.length) throw new Error('同一只股票的异动报警规则重复')
    const etfs = rules.filter(rule => rule.kind === 'etf').map(rule => rule.symbol)
    if (new Set(etfs).size !== etfs.length) throw new Error('同一只 ETF 的放量规则重复')
    config.rules = normalizeRules(rules)
  }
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
