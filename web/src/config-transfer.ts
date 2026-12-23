import { isMarketIndicator, periods, type Period } from './breakout.ts'
import { breakoutMinutes, type Rule } from './alert-engine.ts'
import { anomalyLabels } from './anomaly-types.ts'
import { copy } from './copy.ts'
import { mainlandIndexes } from './index-catalog.ts'
import type { Layout, Theme } from './panels/market-header'
import { fetchJson } from './fetch-json.ts'
import { loadCatalog, type WatchStock } from './stock-catalog.ts'

const configVersion = 2

export type Config = {
  theme: Theme
  layout: Layout
  watchlist: WatchStock[]
  hiddenAnomalies: string[]
  rules: Rule[]
  speech: { voice: boolean; speed: number }
  stockIndicators: { ma: boolean; bbi: boolean }
}

type SavedRule =
  | { kind: 'etf'; symbol: string; threshold: number; minutes: number; multiplier: number }
  | { enabled?: false } & (
    | { kind: 'anomaly'; symbol: string; excludedTypes?: string[] }
    | { kind: 'newHigh' | 'newLow'; symbol: string; periods?: Period[] }
    | { kind: 'flip'; symbol: string }
    | { kind: 'above' | 'below' | 'gain' | 'loss'; symbol: string; threshold: number }
    | { kind: 'rise' | 'fall'; symbol: string; threshold: number; minutes: number }
    | { kind: 'flow'; threshold: number; minutes: number }
  )

export type Transfer = Partial<{
  theme: Theme
  layout: Layout
  watchlist: string[]
  hiddenAnomalies: string[]
  rules: SavedRule[]
  speech: { voice: boolean; speed: number }
  stockIndicators: { ma: boolean; bbi: boolean }
}>

function saveRule(rule: Rule): SavedRule {
  const { kind, symbol, threshold, minutes, excludedTypes } = rule
  if (kind === 'etf') return { kind, symbol, threshold, minutes, multiplier: rule.multiplier }
  const state = rule.enabled ? {} : { enabled: false as const }
  switch (kind) {
    case 'anomaly': return { kind, symbol, ...state, excludedTypes: excludedTypes?.length ? excludedTypes : undefined }
    case 'newHigh': case 'newLow': return { kind, symbol, ...state, periods: rule.periods }
    case 'flip': return { kind, symbol, ...state }
    case 'flow': return { kind, threshold, minutes, ...state }
    case 'rise': case 'fall': return { kind, symbol, threshold, minutes, ...state }
    case 'move': throw new Error('不支持的报警类型')
    default: return { kind, symbol, threshold, ...state }
  }
}

export function serializeConfig({ theme, layout, watchlist, hiddenAnomalies, rules, speech, stockIndicators }: Partial<Config>): string {
  const config: Transfer = {
    theme, layout, watchlist: watchlist?.map(stock => stock.symbol), hiddenAnomalies,
    rules: rules?.map(saveRule),
    speech: speech && { voice: speech.voice, speed: speech.speed },
    stockIndicators: stockIndicators && { ma: stockIndicators.ma, bbi: stockIndicators.bbi },
  }
  return JSON.stringify({ version: configVersion, ...config }, null, 2)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Match the stock and alert endpoints' STOCK_SYMBOL.
// The current transfer format contains only codes. Validate them before any catalog request.
function validEtfCode(symbol: string) {
  return /^(?:sh5[123568]\d{4}|sz15[89]\d{3})$/.test(symbol)
}

function isStockSymbol(value: unknown): value is string {
  return typeof value === 'string' && /^(?:sh(?:60|68)\d{4}|sz(?:00|30)\d{4})$/.test(value)
}

function isSecurity(value: unknown): value is string {
  return typeof value === 'string' && (isStockSymbol(value) || validEtfCode(value))
}

function isAnomalyList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(label => anomalyLabels.includes(label)) &&
    new Set(value).size === value.length
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function parseRule(value: unknown): SavedRule {
  const error = new Error('报警规则格式有误')
  if (!isObject(value)) throw error
  const { kind, symbol, threshold, minutes, enabled, multiplier, excludedTypes } = value
  if (enabled !== undefined && typeof enabled !== 'boolean') throw error
  const state = enabled === false ? { enabled } as const : {}
  if (kind === 'anomaly' && isStockSymbol(symbol)) {
    if (excludedTypes !== undefined && !isAnomalyList(excludedTypes)) throw error
    return { kind, symbol, ...state, excludedTypes: excludedTypes?.length ? excludedTypes : undefined }
  }
  const target = isSecurity(symbol) || mainlandIndexes.some(index => index.symbol === symbol)
  if ((kind === 'newHigh' || kind === 'newLow') && typeof symbol === 'string' &&
      (target || isMarketIndicator(symbol))) {
    const days = value.periods
    if (!target || days === undefined) return { kind, symbol, ...state }
    if (!Array.isArray(days) || !days.length ||
        !days.every(day => periods.includes(day)) || new Set(days).size !== days.length) throw error
    return { kind, symbol, ...state, periods: days }
  }
  if (kind === 'flip' && typeof symbol === 'string' &&
      (target || symbol === 'funding' || symbol === 'breadth')) return { kind, symbol, ...state }
  if (!finite(threshold) || threshold <= 0) throw error
  if ((kind === 'above' || kind === 'below' || kind === 'gain' || kind === 'loss') &&
      typeof symbol === 'string' && target) return { kind, symbol, threshold, ...state }
  if (!finite(minutes) || !Number.isInteger(minutes) || minutes < 1 || minutes > 60) throw error
  if (kind === 'flow' && symbol === undefined) return { kind, threshold, minutes, ...state }
  if ((kind === 'rise' || kind === 'fall') && typeof symbol === 'string' && target) return { kind, symbol, threshold, minutes, ...state }
  if (kind === 'etf' && typeof symbol === 'string' && validEtfCode(symbol) &&
      finite(multiplier) && multiplier > 0) return { kind, symbol, threshold, minutes, multiplier }
  throw error
}

function parseRules(value: unknown) {
  if (!Array.isArray(value)) throw new Error('报警规则格式有误')
  const rules = value.map(parseRule)
  const seen = new Set<string>()
  for (const rule of rules) {
    if (rule.kind !== 'newHigh' && rule.kind !== 'newLow' && rule.kind !== 'flip' && rule.kind !== 'anomaly' && rule.kind !== 'etf') continue
    const target = rule.kind + rule.symbol
    if (seen.has(target)) throw new Error(rule.kind === 'anomaly' ? '同一只股票的异动报警规则重复'
      : rule.kind === 'etf' ? '同一只 ETF 的放量规则重复'
      : rule.kind === 'flip' ? '同一标的的涨跌报警规则重复' : '同一标的的突破报警规则重复')
    seen.add(target)
  }
  return rules
}

export function parseConfig(text: string): Transfer {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('请输入有效的 JSON 配置文本')
  }
  if (!isObject(data) || typeof data.version !== 'number') throw new Error('配置格式有误')
  if (data.version < configVersion) throw new Error('配置版本过旧，请使用新版看板重新导出')
  if (data.version !== configVersion) throw new Error('配置版本不支持')

  const { theme, layout, watchlist, hiddenAnomalies, rules, speech, stockIndicators } = data
  const config: Transfer = {}
  if (theme !== undefined) {
    if (typeof theme !== 'string' || !Object.hasOwn(copy.controls.themes, theme)) throw new Error('主题无效')
    config.theme = theme as Theme
  }
  if (layout !== undefined) {
    if (typeof layout !== 'string' || !Object.hasOwn(copy.controls.modes, layout)) throw new Error('布局无效')
    config.layout = layout as Layout
  }
  if (watchlist !== undefined) {
    if (!Array.isArray(watchlist) || !watchlist.every(isSecurity) || new Set(watchlist).size !== watchlist.length) {
      throw new Error('自选关注格式有误或代码重复')
    }
    config.watchlist = watchlist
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

export function receivedConfig(text: string, allowed: Module[]): Transfer {
  const config = parseConfig(text)
  return Object.fromEntries(Object.entries(config).filter(([key]) => allowed.includes(key as Module)))
}

export async function resolveConfig({ watchlist, rules, ...settings }: Transfer): Promise<Partial<Config>> {
  const targets = [...watchlist ?? [], ...(rules ?? []).flatMap(rule => rule.kind === 'flow' ? [] : [rule.symbol])]
  const needsStocks = targets.some(isStockSymbol)
  const needsFunds = targets.some(validEtfCode) || (rules?.some(rule => rule.kind === 'etf') ?? false)
  const [stocks, funds] = await Promise.all([
    needsStocks ? loadCatalog() : undefined,
    needsFunds ? fetchJson<WatchStock[]>('/api/catalog?kind=etf').catch(() => undefined) : undefined,
  ])
  if (needsStocks && !stocks) throw new Error('无法加载股票名录，请稍后重试')
  if (needsFunds && !funds) throw new Error('无法加载 ETF 名录，请稍后重试')
  const catalog = new Map([...stocks ?? [], ...funds ?? []].map(row => [row.symbol, row]))
  function security(symbol: string) {
    const row = catalog.get(symbol)
    if (!row || row.kind !== (validEtfCode(symbol) ? 'etf' : 'stock')) {
      throw new Error(`未找到${validEtfCode(symbol) ? ' ETF ' : '股票 '}${symbol}`)
    }
    return { symbol, name: row.name, kind: row.kind }
  }
  const config: Partial<Config> = settings
  if (watchlist) config.watchlist = watchlist.map(security)
  if (rules) config.rules = rules.map((rule, index): Rule => {
    if (rule.kind === 'etf') return { ...rule, id: 'etf-' + rule.symbol, name: security(rule.symbol).name }
    const symbol = rule.kind === 'flow' ? 'funding' : rule.symbol
    const ref = isSecurity(symbol) ? security(symbol) : undefined
    const target = ref?.kind === 'etf' ? { etfName: ref.name } : ref ? { stockName: ref.name } : {}
    // The imported list replaces all rules. Its position distinguishes multiple thresholds on one target.
    return {
      ...rule, ...target, symbol, id: 'import-' + index, enabled: rule.enabled ?? true,
      threshold: 'threshold' in rule ? rule.threshold : 0,
      minutes: 'minutes' in rule ? rule.minutes : breakoutMinutes,
    }
  })
  return config
}
