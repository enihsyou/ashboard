import { defaultMarketAnomalyCooldown, speechSpeed } from '../alerts/alert-constants.ts'
import {
  configModules,
  configVersion,
  normalizeConfig,
  isModuleValid,
  type Config,
  type MarketAnomalyAlertConfig,
  type Module,
} from './config-transfer.ts'
import { createVersionedRawStore, isObject } from '../storage.ts'

export const defaultCandleIndicators = { ma: true, bbi: false }
export const defaultMarketAnomalies: MarketAnomalyAlertConfig = {
  enabled: false,
  etfVoice: true,
  waveVoice: true,
  types: [],
  cooldownMinutes: defaultMarketAnomalyCooldown,
}

export const defaultConfig: Config = {
  theme: 'system',
  layout: 'auto',
  hiddenAnomalies: [],
  marketAnomalies: defaultMarketAnomalies,
  watchlist: [],
  rules: [],
  watchTemplate: {},
  speech: { voice: true, speed: speechSpeed.initial },
  stockIndicators: defaultCandleIndicators,
}

const configStore = createVersionedRawStore({ prefix: 'ashboard:config', version: configVersion })
export const configStorageKey = configStore.key

function extractModules(source: Record<string, unknown>, warnOnInvalid: boolean) {
  normalizeConfig(source)
  const config: Config = { ...defaultConfig }
  const inherited: Module[] = []
  const failed: Module[] = []
  for (const key of configModules) {
    if (!Object.hasOwn(source, key)) continue
    if (isModuleValid(key, source[key])) {
      ;(config as Record<Module, unknown>)[key] = source[key]
      inherited.push(key)
    } else {
      failed.push(key)
      if (warnOnInvalid) console.warn('本地配置模块无效，已回退默认值', key)
    }
  }
  return { config, inherited, failed }
}

export function writeConfig(config: Config) {
  return configStore.write(JSON.stringify({ version: configVersion, ...config }))
}

/** 读取本机偏好，缺少当前版本时尝试从旧记录恢复并写入当前版本。 */
export function readConfig(): Config {
  const raw = configStore.read()
  if (raw === undefined) return { ...defaultConfig }
  if (raw != null) {
    try {
      const saved: unknown = JSON.parse(raw)
      if (!isObject(saved) || saved.version !== configVersion) throw new Error('存储版本不匹配')
      return extractModules(saved, true).config
    } catch (error) {
      console.warn('无法解析本地配置', configStore.key, error instanceof SyntaxError ? 'JSON 格式无效' : error)
      return { ...defaultConfig }
    }
  }

  for (const older of configStore.listOlder()) {
    try {
      const saved: unknown = JSON.parse(older.raw)
      if (!isObject(saved)) continue
      const { config } = extractModules(saved, true)
      writeConfig(config)
      return config
    } catch {
      continue
    }
  }
  return { ...defaultConfig }
}

/** 重新读取本机配置后按模块浅合并并保存。修改嵌套字段时需传入整个模块。 */
export function updateConfig(patch: Partial<Config>): Config {
  const next: Config = { ...readConfig(), ...patch }
  writeConfig(next)
  return next
}

export type LegacyConfig = {
  key: string
  version: number
  raw: string
  formatted: string
  inheritedModules: Module[]
  failedModules: Module[]
  malformed: boolean
}

export function readLegacyConfigs(): LegacyConfig[] {
  return configStore.listOlder().map(({ key, version, raw }) => {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!isObject(parsed)) throw new Error('配置格式有误')
      const { inherited, failed } = extractModules({ ...parsed }, false)
      return {
        key,
        version,
        raw,
        formatted: JSON.stringify(parsed, null, 2),
        inheritedModules: inherited,
        failedModules: failed,
        malformed: false,
      }
    } catch {
      return {
        key,
        version,
        raw,
        formatted: raw,
        inheritedModules: [],
        failedModules: [],
        malformed: true,
      }
    }
  })
}

export function removeLegacyConfig(key: string) {
  configStore.removeKey(key)
}

export function clearLegacyConfigs() {
  configStore.clearOlder()
}
