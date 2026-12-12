import { useEffect, useState } from 'react'
import { fetchJson } from './fetch-json'

// A missing URL pauses the request. Undefined means loading, null means failure.
export function useJson<T>(url?: string) {
  const [result, setResult] = useState<{ url: string; data: T | null }>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    void fetchJson<T>(url, controller.signal)
      .then(data => setResult({ url, data }))
      .catch(() => { if (!controller.signal.aborted) setResult({ url, data: null }) })
    return () => controller.abort()
  }, [url, attempt])

  function retry() {
    setResult(undefined)
    setAttempt(value => value + 1)
  }
  return { data: result && result.url === url ? result.data : undefined, retry }
}
