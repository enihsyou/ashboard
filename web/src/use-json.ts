import { useEffect, useState } from 'react'
import { fetchJson } from './fetch-json'

/** 按 URL 加载 JSON，省略 URL 时暂停。加载中或暂停时数据为 undefined，请求失败为 null。 */
export function useJson<T>(url?: string) {
  return useResource<T>(url, fetchJson)
}

/** 按键加载资源，换键或卸载时取消旧请求。保持 load 引用稳定，避免每次渲染都重新请求。 */
export function useResource<T>(key: string | undefined, load: (key: string, signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<{ key: string; data: T | null }>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    void load(key, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setResult({ key, data })
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ key, data: null })
      })
    return () => controller.abort()
  }, [key, load, attempt])

  function retry() {
    setResult(undefined)
    setAttempt(value => value + 1)
  }
  return { data: result && result.key === key ? result.data : undefined, retry }
}
