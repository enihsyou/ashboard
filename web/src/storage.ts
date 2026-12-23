export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type Validator<T> = (value: unknown) => value is T

export function createStore<T>({ key, version, fallback, validate }: {
  key: string; version: number; fallback: T; validate: Validator<T>
}) {
  return {
    read(): T {
      try {
        const raw = localStorage.getItem(key)
        if (raw == null) return fallback
        const saved: unknown = JSON.parse(raw)
        if (!isObject(saved) || saved.version !== version) throw new Error('存储版本不匹配')
        if (!validate(saved.data)) throw new Error('存储内容无效')
        return saved.data
      } catch (error) {
        console.warn('无法读取本地数据', key, error instanceof SyntaxError ? 'JSON 格式无效' : error)
        return fallback
      }
    },
    write(data: T) {
      try {
        const raw = JSON.stringify({ version, data })
        localStorage.setItem(key, raw)
        return raw
      } catch (error) {
        console.warn('无法写入本地数据', key, error)
      }
    },
    remove() {
      try {
        localStorage.removeItem(key)
      } catch (error) {
        console.warn('无法移除本地数据', key, error)
      }
    },
  }
}
