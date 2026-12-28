import { fetchApi } from '../telemetry'
import { mergeProfile, parseProfile, type ProfileDay, type Snapshot } from './profile-data'

// Small responses finish faster inline than starting a new worker.
const workerThreshold = 128 * 1024

async function prepare(buffer: ArrayBuffer, signal: AbortSignal) {
  signal.throwIfAborted()
  if (buffer.byteLength < workerThreshold || typeof Worker === 'undefined') return parseProfile(buffer)
  const worker = new Worker(new URL('./profile.worker.ts', import.meta.url), { type: 'module' })
  const promise = new Promise<ProfileDay[]>((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    worker.onmessage = event => resolve(event.data)
    worker.onerror = event => reject(new Error(event.message))
    worker.postMessage(buffer, [buffer])
  })
  return promise.finally(() => worker.terminate())
}

export function profileLoader(symbol: string) {
  let snapshot: Snapshot | undefined
  return async (key: string, signal: AbortSignal) => {
    const url = '/api/price-profile/' + symbol + '?days=' + key
    const base = snapshot
    const response = await fetchApi(base?.version ? url + '&base=' + base.version : url, { signal })
    if (!response.ok) throw new Error('分价成交请求失败 ' + response.status)
    const days = await prepare(await response.arrayBuffer(), signal)
    signal.throwIfAborted()
    snapshot = mergeProfile(base, days, response.headers)
    return snapshot.days
  }
}
