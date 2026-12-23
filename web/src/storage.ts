export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type Validator<T> = (value: unknown) => value is T

export function createStore<T>({ key, version, fallback, validate }: {
  key: string; version: number; fallback: T; validate: Validator<T>
}) {
  // Read-modify-write callers must distinguish an unavailable store from an empty one.
  function load() {
    let raw: string | null
    try {
      raw = globalThis.localStorage?.getItem(key)
    } catch (error) {
      console.warn('无法读取本地数据', key, error)
      return
    }
    if (raw != null) {
      try {
        const saved: unknown = JSON.parse(raw)
        if (!isObject(saved) || saved.version !== version) throw new Error('存储版本不匹配')
        if (!validate(saved.data)) throw new Error('存储内容无效')
        return { data: saved.data, raw }
      } catch (error) {
        console.warn('无法解析本地数据', key, error instanceof SyntaxError ? 'JSON 格式无效' : error)
      }
    }
    return { data: fallback, raw: '' }
  }

  return {
    load,
    read(): T {
      const saved = load()
      return saved ? saved.data : fallback
    },
    write(data: T) {
      try {
        const storage = globalThis.localStorage
        if (!storage) return
        const raw = JSON.stringify({ version, data })
        storage.setItem(key, raw)
        return raw
      } catch (error) {
        console.warn('无法写入本地数据', key, error)
      }
    },
    remove() {
      try {
        globalThis.localStorage?.removeItem(key)
      } catch (error) {
        console.warn('无法移除本地数据', key, error)
      }
    },
  }
}

// Match the 50-session review window. Days with no records consume no buckets.
export const historyDays = 50

export function DatedLog<T>({ prefix, maxDays, validate }: {
  prefix: string; maxDays: number; validate: Validator<T>
}) {
  const namespace = prefix + ':'
  const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
  const bucket = (date: string) => createStore<T | undefined>({
    key: namespace + date, version: 1, fallback: undefined, validate,
  })
  let latestWrite: string | undefined

  function dates() {
    const days: string[] = []
    try {
      const storage = globalThis.localStorage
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
    days.sort().reverse()
    for (const date of days.splice(maxDays)) bucket(date).remove()
    return days
  }

  return {
    dates,
    read(date: string) {
      return bucket(date).read()
    },
    latest() {
      const date = dates()[0]
      if (!date) return
      const saved = bucket(date).load()
      if (saved?.data !== undefined) return { date, data: saved.data, raw: saved.raw }
    },
    write(date: string, data: T) {
      if (!validDate(date)) throw new Error('记录日期无效')
      const raw = bucket(date).write(data)
      // Alert and speech-status writes often touch the same day in quick succession.
      if (raw && date !== latestWrite) latestWrite = dates()[0]
      return raw
    },
    clear() {
      for (const date of dates()) bucket(date).remove()
      latestWrite = undefined
    },
  }
}
