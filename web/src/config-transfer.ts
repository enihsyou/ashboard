import { isAnomalyList, validRules, type Rule } from './alert-book.ts'
import { speechSpeed } from './alert-constants.ts'
import { isSecurity } from './target-catalog.ts'
import type { SecurityRef } from './contract'
import { copy } from './copy.ts'
import type { Layout, Theme } from './panels/market-header'
import { isObject } from './storage.ts'

const configVersion = 5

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

export const validModule: { [K in Module]: (value: unknown) => value is Config[K] } = {
  theme: (value): value is Theme => typeof value === 'string' && Object.hasOwn(copy.controls.themes, value),
  layout: (value): value is Layout => typeof value === 'string' && Object.hasOwn(copy.controls.modes, value),
  watchlist: (value): value is SecurityRef[] => Array.isArray(value) && value.every(isSecurity) &&
    new Set(value.map(item => item.symbol)).size === value.length,
  hiddenAnomalies: isAnomalyList,
  rules: validRules,
  speech: (value): value is Config['speech'] => isObject(value) && Object.keys(value).length === 2 && typeof value.voice === 'boolean' &&
    typeof value.speed === 'number' && value.speed >= speechSpeed.min && value.speed <= speechSpeed.max,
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
