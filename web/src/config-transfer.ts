import { isMarketIndicator, periods } from './breakout.ts'
import { breakoutMinutes, type Rule } from './alert-engine.ts'
import { anomalyLabels } from './anomaly-types.ts'
import type { SecurityRef } from './contract'
import { copy } from './copy.ts'
import { mainlandIndexes } from './index-catalog.ts'
import type { Layout, Theme } from './panels/market-header'
import { isObject } from './storage.ts'

const configVersion = 3
const maxWindowMinutes = 60
const minSpeed = .75
const maxSpeed = 2.5

export type Config = {
  theme: Theme
  layout: Layout
  watchlist: SecurityRef[]
  hiddenAnomalies: string[]
  rules: Rule[]
  speech: { voice: boolean; speed: number }
  stockIndicators: { ma: boolean; bbi: boolean }
}

export type Module = keyof Config
export const configLabels = {
  theme: '主题', layout: '布局', watchlist: '自选关注', hiddenAnomalies: '异动类型', rules: '报警规则',
  speech: '语音播报', stockIndicators: '个股指标',
} satisfies Record<Module, string>
export const configModules = Object.keys(configLabels) as Module[]

// Validate the declared kind against backend instruments, without guessing it from the code.
const stockCode = /^(?:sh(?:60|68)\d{4}|sz(?:00|30)\d{4})$/
const etfCode = /^(?:sh5[123568]\d{4}|sz15[89]\d{3})$/

function named(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim()
}

export function isSecurity(value: unknown): value is SecurityRef {
  if (!isObject(value) || Object.keys(value).length !== 3 || !named(value.name) || typeof value.symbol !== 'string') return false
  return value.kind === 'stock' ? stockCode.test(value.symbol) : value.kind === 'etf' && etfCode.test(value.symbol)
}

function isAnomalyList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(label => anomalyLabels.includes(label)) &&
    new Set(value).size === value.length
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

const ruleFields = new Set(['id', 'kind', 'symbol', 'threshold', 'minutes', 'enabled', 'stockName', 'etfName',
  'name', 'multiplier', 'excludedTypes', 'periods'])

function isRule(value: unknown): value is Rule {
  if (!isObject(value) || !Object.keys(value).every(key => ruleFields.has(key))) return false
  const { id, kind, symbol, threshold, minutes, enabled, multiplier, excludedTypes, periods: days, stockName, etfName, name } = value
  if (!named(id) || typeof symbol !== 'string' || !finite(threshold) ||
      !finite(minutes) || !Number.isInteger(minutes) || minutes < 1 || minutes > maxWindowMinutes) return false

  if (kind === 'etf') return etfCode.test(symbol) && named(name) && enabled === undefined &&
    threshold > 0 && finite(multiplier) && multiplier > 0 && stockName === undefined && etfName === undefined &&
    days === undefined && excludedTypes === undefined
  if (typeof enabled !== 'boolean' || multiplier !== undefined || name !== undefined) return false

  const stock = stockCode.test(symbol)
  const etf = etfCode.test(symbol)
  if (stock ? !named(stockName) : stockName !== undefined) return false
  if (etf ? !named(etfName) : etfName !== undefined) return false
  const quote = stock || etf || mainlandIndexes.some(index => index.symbol === symbol)
  if (kind === 'anomaly') return stock && threshold === 0 && minutes === 1 && days === undefined &&
    (excludedTypes === undefined || isAnomalyList(excludedTypes))
  if (excludedTypes !== undefined) return false
  if (kind === 'newHigh' || kind === 'newLow') {
    if (threshold !== 0 || minutes !== breakoutMinutes) return false
    if (isMarketIndicator(symbol)) return days === undefined
    return quote && (days === undefined || (Array.isArray(days) && days.length > 0 &&
      days.every(day => periods.includes(day)) && new Set(days).size === days.length))
  }
  if (days !== undefined) return false
  if (kind === 'flip') return threshold === 0 && minutes === breakoutMinutes &&
    (quote || symbol === 'funding' || symbol === 'breadth')
  if (threshold <= 0) return false
  if (kind === 'flow') return symbol === 'funding'
  return quote && (kind === 'above' || kind === 'below' || kind === 'gain' || kind === 'loss' ||
    kind === 'rise' || kind === 'fall')
}

function validRules(value: unknown): value is Rule[] {
  if (!Array.isArray(value)) return false
  const ids = new Set<string>()
  const unique = new Set<string>()
  for (const [index, rule] of value.entries()) {
    if (!isRule(rule)) throw new Error(`第 ${index + 1} 条报警规则的标的或参数无效`)
    const { id, kind, symbol } = rule
    if (kind === 'newHigh' || kind === 'newLow' || kind === 'flip' || kind === 'anomaly' || kind === 'etf') {
      const key = kind + ':' + symbol
      if (unique.has(key)) throw new Error(`${symbol} 的同类报警规则重复`)
      unique.add(key)
    }
    if (ids.has(id)) throw new Error('报警规则 ID 重复')
    ids.add(id)
  }
  return true
}

export const validModule: { [K in Module]: (value: unknown) => value is Config[K] } = {
  theme: (value): value is Theme => typeof value === 'string' && Object.hasOwn(copy.controls.themes, value),
  layout: (value): value is Layout => typeof value === 'string' && Object.hasOwn(copy.controls.modes, value),
  watchlist: (value): value is SecurityRef[] => Array.isArray(value) && value.every(isSecurity) &&
    new Set(value.map(item => item.symbol)).size === value.length,
  hiddenAnomalies: isAnomalyList,
  rules: validRules,
  speech: (value): value is Config['speech'] => isObject(value) && Object.keys(value).length === 2 && typeof value.voice === 'boolean' &&
    finite(value.speed) && value.speed >= minSpeed && value.speed <= maxSpeed,
  stockIndicators: (value): value is Config['stockIndicators'] => isObject(value) && Object.keys(value).length === 2 &&
    typeof value.ma === 'boolean' && typeof value.bbi === 'boolean',
}

function validateConfig(input: unknown): asserts input is Partial<Config> {
  if (!isObject(input)) throw new Error('配置格式有误')
  if (!Object.keys(input).length) throw new Error('未找到可导入的配置')
  for (const key of Object.keys(input) as Module[]) {
    if (!Object.hasOwn(validModule, key)) throw new Error('配置包含未知模块')
    if (!validModule[key](input[key])) throw new Error(configLabels[key] + '无效或重复')
  }
}

export function serializeConfig(config: Partial<Config>): string {
  validateConfig(config)
  return JSON.stringify({ version: configVersion, ...config }, null, 2)
}

export function parseConfig(text: string): Partial<Config> {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('请输入有效的 JSON 配置文本')
  }
  if (!isObject(data) || typeof data.version !== 'number') throw new Error('配置格式有误')
  const { version, ...config } = data
  if (version !== configVersion) throw new Error('配置版本不支持，请用当前版本重新导出')
  validateConfig(config)
  return config
}

export function receivedConfig(text: string, allowed: Module[]): Partial<Config> {
  const config = parseConfig(text)
  return Object.fromEntries(Object.entries(config).filter(([key]) => allowed.includes(key as Module)))
}
