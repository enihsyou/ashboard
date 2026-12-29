import { useEffect, useState } from 'react'
import { fetchJson } from './fetch-json'

// A missing URL pauses the request. Undefined means loading, null means failure.
export function useJson<T>(url?: string) {
  return useResource<T>(url, fetchJson)
}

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
