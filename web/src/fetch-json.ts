import { fetchApi } from './diagnostics.ts'
import { startTiming } from './performance-sample.ts'

export async function fetchJson<T>(url: string, signal?: AbortSignal, detail?: string): Promise<T> {
  const response = await fetchApi(url, { signal }, detail)
  if (!response.ok) throw new Error(`GET ${url}: ${response.status}`)
  const finish = startTiming('work', 'HTTP JSON 读取与解析')
  try {
    const data: T = await response.json()
    signal?.throwIfAborted()
    return data
  } finally {
    finish?.()
  }
}
