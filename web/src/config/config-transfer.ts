import { isBatchRecipe, type BatchRecipe } from '../alerts/alert-batch.ts'
import { isAnomalyList, validRules, type Rule } from '../alerts/alert-book.ts'
import { marketAnomalyCooldowns, speechSpeed, type MarketAnomalyCooldown } from '../alerts/alert-constants.ts'
import { fixedTarget, isSecurity } from '../alerts/target-catalog.ts'
import type { SecurityRef } from '../contract'
import { copy } from '../copy.ts'
import type { Layout, Theme } from '../panels/market-header'
import { isObject } from '../storage.ts'

export const configVersion = 5

export type MarketAnomalyAlertConfig = {
  enabled: boolean
  etfVoice: boolean
  waveVoice: boolean
  types: string[]
  cooldownMinutes: MarketAnomalyCooldown
}

export type Config = {
  theme: Theme
  layout: Layout
  watchlist: SecurityRef[]
  hiddenAnomalies: string[]
  marketAnomalies: MarketAnomalyAlertConfig
  rules: Rule[]
  watchTemplate: BatchRecipe
  speech: { voice: boolean; speed: number }
  stockIndicators: { ma: boolean; bbi: boolean }
}

export type Module = keyof Config
export const configLabels = {
  theme: '主题', layout: '布局', watchlist: '自选关注', hiddenAnomalies: '异动类型',
  marketAnomalies: '全市场异动', rules: '报警规则',
  watchTemplate: '自选模板', speech: '语音播报', stockIndicators: '股票与 ETF 日 K 指标',
} satisfies Record<Module, string>
export const configModules = Object.keys(configLabels) as Module[]

export const validModule: { [K in Module]: (value: unknown) => value is Config[K] } = {
  theme: (value): value is Theme => typeof value === 'string' && Object.hasOwn(copy.controls.themes, value),
  layout: (value): value is Layout => typeof value === 'string' && Object.hasOwn(copy.controls.modes, value),
  watchlist: (value): value is SecurityRef[] => Array.isArray(value) && value.every(isSecurity) &&
    new Set(value.map(item => item.symbol)).size === value.length,
  hiddenAnomalies: isAnomalyList,
  marketAnomalies: (value): value is MarketAnomalyAlertConfig => isObject(value) && Object.keys(value).length === 5 &&
    typeof value.waveVoice === 'boolean' &&
    typeof value.etfVoice === 'boolean' &&
    typeof value.enabled === 'boolean' && isAnomalyList(value.types) &&
    (value.cooldownMinutes === null || typeof value.cooldownMinutes === 'number') &&
    (marketAnomalyCooldowns as readonly (number | null)[]).includes(value.cooldownMinutes),
  rules: validRules,
  watchTemplate: isBatchRecipe,
  speech: (value): value is Config['speech'] => isObject(value) && Object.keys(value).length === 2 && typeof value.voice === 'boolean' &&
    typeof value.speed === 'number' && value.speed >= speechSpeed.min && value.speed <= speechSpeed.max,
  stockIndicators: (value): value is Config['stockIndicators'] => isObject(value) && Object.keys(value).length === 2 &&
    typeof value.ma === 'boolean' && typeof value.bbi === 'boolean',
}

export function isModuleValid<K extends Module>(key: K, value: unknown): value is Config[K] {
  try {
    return validModule[key](value)
  } catch {
    return false
  }
}

export class ConfigVersionError extends Error {
  readonly version: number
  constructor(version: number) {
    super(`配置版本 v${version} 不支持，当前版本为 v${configVersion}`)
    this.name = 'ConfigVersionError'
    this.version = version
  }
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

// Earlier v5 clients stored individual volume alerts alongside ordinary ETF price rules.
export function normalizeConfig(config: Record<string, unknown>) {
  const market = config.marketAnomalies
  if (isObject(market)) {
    if (!Object.hasOwn(market, 'etfVoice')) market.etfVoice = true
    if (!Object.hasOwn(market, 'waveVoice')) {
      const { upperBreakVoice, lowerBreakVoice, ...rest } = market
      // Preserve either mute when combining the two v5 switches.
      if (typeof upperBreakVoice === 'boolean' && typeof lowerBreakVoice === 'boolean') {
        config.marketAnomalies = { ...rest, waveVoice: upperBreakVoice && lowerBreakVoice }
      } else if (upperBreakVoice === undefined && lowerBreakVoice === undefined) {
        market.waveVoice = true
      }
    }
  }
  if (!Array.isArray(config.rules)) return
  const rules = config.rules.filter(rule => !isObject(rule) || rule.kind !== 'etf')
  for (const rule of rules) {
    if (!isObject(rule)) continue
    const target = fixedTarget(rule.target)
    if (target) rule.target = { ...target }
  }
  config.rules = rules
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
  if (version !== configVersion) throw new ConfigVersionError(version)
  normalizeConfig(config)
  validateConfig(config)
  return config
}

export function receivedConfig(text: string, allowed: Module[]): Partial<Config> {
  const config = parseConfig(text)
  return Object.fromEntries(Object.entries(config).filter(([key]) => allowed.includes(key as Module)))
}

const schemaSourceFiles = [
  'web/src/config/config-transfer.ts',
  'web/src/alerts/alert-book.ts',
  'web/src/alerts/target-catalog.ts',
  'web/src/alerts/alert-batch.ts',
] as const

export function buildMigrationPrompt({
  raw,
  sourceVersion,
  failedModules = [],
  repositoryUrl,
  ref,
}: {
  raw: string
  sourceVersion?: number
  failedModules?: readonly Module[]
  repositoryUrl: string
  ref: string
}): string {
  const repo = repositoryUrl.replace(/\/+$/, '')
  const links = schemaSourceFiles.map(file => `- ${repo}/blob/${ref}/${file}`).join('\n')
  const from = sourceVersion !== undefined ? `v${sourceVersion} ` : ''
  const lines = [
    `请将下面这份旧版 ashboard ${from}配置转换为当前 v${configVersion} 可直接导入的 JSON 配置，只输出合法 JSON。`,
    ...(failedModules.length
      ? [`未能自动沿用的模块：${failedModules.map(key => `${configLabels[key]}（${key}）`).join('、')}。`]
      : []),
    '当前版本的完整配置结构与校验规则见源码：',
    links,
    `如需对照旧版字段含义，可在仓库历史标签查看：${repo}/tags`,
    '',
    '旧版配置原文：',
    '```json',
    raw.trim(),
    '```',
  ]
  return lines.join('\n')
}
