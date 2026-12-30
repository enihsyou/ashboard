import { fetchParsed } from '../fetch-json.ts'
import { recordProfileDraw } from '../telemetry.ts'
import { mergeProfile, parseProfile, type ProfileDay, type Snapshot } from './profile-data.ts'

// Small responses finish faster inline than starting a new worker.
const workerThreshold = 128 * 1024

async function prepare(buffer: ArrayBuffer, signal: AbortSignal) {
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

/** 为单个标的创建加载器，切换天数时复用上次快照。将 onDraw 交给图表记录首次绘制耗时。 */
export function profileLoader(symbol: string) {
  let snapshot: Snapshot | undefined
  return async (key: string, signal: AbortSignal) => {
    const url = '/api/price-profile/' + symbol + '?days=' + key
    const base = snapshot
    const start = performance.now()
    snapshot = await fetchParsed(base?.version ? url + '&base=' + base.version : url, signal, async (buffer, headers) =>
      mergeProfile(base, await prepare(buffer, signal), headers),
    )
    const ready = performance.now()
    let drawn = false
    function onDraw(svg: SVGSVGElement | null) {
      // A change of period can remount the heatmap without another fetch.
      if (!svg || drawn) return
      drawn = true
      const now = performance.now()
      recordProfileDraw(Number(key), now - ready, now - start)
    }
    return { days: snapshot.days, onDraw }
  }
}
