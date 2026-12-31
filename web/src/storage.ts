import { simulationMode } from './simulation/mode.ts'

function memoryStorage() {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  }
}

// 设置与规则始终持久化。模拟行情、报警历史和诊断仅在当前页面有效。
const transient = simulationMode ? memoryStorage() : undefined
const persistent = () => globalThis.localStorage
const runtime = () => transient ?? persistent()

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type Validator<T> = (value: unknown) => value is T

function envelopeStore<T>(storageKey: string, version: number, fallback: T, validate: Validator<T>, store: typeof runtime = persistent) {
  // Read-modify-write callers must distinguish an unavailable store from an empty one.
  function load() {
    let raw: string | null
    try {
      raw = store()?.getItem(storageKey)
    } catch (error) {
      console.warn('无法读取本地数据', storageKey, error)
      return
    }
    if (raw != null) {
      try {
        const saved: unknown = JSON.parse(raw)
        if (!isObject(saved) || saved.version !== version) throw new Error('存储版本不匹配')
        if (!validate(saved.data)) throw new Error('存储内容无效')
        return { data: saved.data, raw }
      } catch (error) {
        console.warn('无法解析本地数据', storageKey, error instanceof SyntaxError ? 'JSON 格式无效' : error)
      }
    }
    return { data: fallback, raw: '' }
  }

  return {
    key: storageKey,
    load,
    read(): T {
      const saved = load()
      return saved ? saved.data : fallback
    },
    write(data: T) {
      try {
        const storage = store()
        if (!storage) return
        const raw = JSON.stringify({ version, data })
        storage.setItem(storageKey, raw)
        return raw
      } catch (error) {
        console.warn('无法写入本地数据', storageKey, error)
      }
    },
    remove() {
      try {
        store()?.removeItem(storageKey)
      } catch (error) {
        console.warn('无法移除本地数据', storageKey, error)
      }
    },
  }
}

/** 创建带版本和读取校验的本地存储。读取失败时 read 返回默认值，需要区分存储访问异常时用 load。 */
export function createStore<T>({
  key,
  version,
  fallback,
  validate,
  scope,
}: {
  scope?: 'runtime' | 'preferences'
  key: string
  version: number
  fallback: T
  validate: Validator<T>
}) {
  return envelopeStore(`${key}:v${version}`, version, fallback, validate, scope === 'runtime' ? runtime : persistent)
}

export type VersionedRawEntry = {
  key: string
  version: number
  raw: string
}

/** 按版本保存原始字符串，迁移时可按版本从新到旧列出旧记录。带数据校验的存储用 createStore。 */
export function createVersionedRawStore({ prefix, version }: { prefix: string; version: number }) {
  const namespace = prefix + ':v'
  const storageKey = namespace + version

  function listOlder(): VersionedRawEntry[] {
    const entries: VersionedRawEntry[] = []
    try {
      const storage = globalThis.localStorage
      if (!storage) return entries
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)
        if (!key?.startsWith(namespace)) continue
        const suffix = key.slice(namespace.length)
        if (!/^[1-9]\d*$/.test(suffix)) continue
        const found = Number(suffix)
        if (found >= version) continue
        const raw = storage.getItem(key)
        if (raw != null) entries.push({ key, version: found, raw })
      }
    } catch (error) {
      console.warn('无法列出旧版数据', prefix, error)
      return []
    }
    return entries.sort((a, b) => b.version - a.version)
  }

  return {
    key: storageKey,
    read(): string | null | undefined {
      try {
        return globalThis.localStorage?.getItem(storageKey) ?? null
      } catch (error) {
        console.warn('无法读取本地数据', storageKey, error)
        return
      }
    },
    write(raw: string) {
      try {
        const storage = globalThis.localStorage
        if (!storage) return
        storage.setItem(storageKey, raw)
        return raw
      } catch (error) {
        console.warn('无法写入本地数据', storageKey, error)
      }
    },
    remove() {
      try {
        globalThis.localStorage?.removeItem(storageKey)
      } catch (error) {
        console.warn('无法移除本地数据', storageKey, error)
      }
    },
    listOlder,
    removeKey(targetKey: string) {
      try {
        globalThis.localStorage?.removeItem(targetKey)
      } catch (error) {
        console.warn('无法移除本地数据', targetKey, error)
      }
    },
    clearOlder() {
      for (const entry of listOlder()) {
        try {
          globalThis.localStorage?.removeItem(entry.key)
        } catch (error) {
          console.warn('无法移除本地数据', entry.key, error)
        }
      }
    },
  }
}

export const historyDays = 50

/** 按 YYYY-MM-DD 分日存储运行记录，写入新日期时清理旧记录。maxDays 只计算有记录的日期。 */
export function DatedLog<T>({
  prefix,
  maxDays,
  validate,
  keepDate,
}: {
  prefix: string
  maxDays: number
  validate: Validator<T>
  keepDate?: (date: string) => boolean
}) {
  const namespace = prefix + ':'
  const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
  const bucket = (date: string) => envelopeStore<T | undefined>(namespace + date, 1, undefined, validate, runtime)
  let latestWrite: string | undefined

  function storedDates() {
    const days: string[] = []
    try {
      const storage = runtime()
      if (!storage) return days
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)
        if (!key?.startsWith(namespace)) continue
        const date = key.slice(namespace.length)
        if (validDate(date)) days.push(date)
      }
    } catch (error) {
      console.warn('无法列出本地记录', prefix, error)
      return []
    }
    return days.sort().reverse()
  }

  function prune() {
    const days = storedDates()
    const eligible = keepDate ? days.filter(keepDate) : days
    const retained = new Set(eligible.slice(0, maxDays))
    for (const day of days) if (!retained.has(day)) bucket(day).remove()
    latestWrite = eligible[0]
  }

  return {
    dates: () => storedDates().slice(0, maxDays),
    read(date: string) {
      return bucket(date).read()
    },
    latest() {
      const date = storedDates()[0]
      if (!date) return
      const saved = bucket(date).load()
      if (saved?.data !== undefined) return { date, data: saved.data, raw: saved.raw }
    },
    write(date: string, data: T) {
      if (!validDate(date)) throw new Error('记录日期无效')
      const raw = bucket(date).write(data)
      // Alert and speech-status writes often touch the same day in quick succession.
      if (raw && date !== latestWrite) prune()
      return raw
    },
    clear() {
      for (const date of storedDates()) bucket(date).remove()
      latestWrite = undefined
    },
  }
}
