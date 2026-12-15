import type { BreadthDistribution } from './contract'
import { fetchJson } from './fetch-json.ts'

export function watchDistribution(polling: boolean, update: (data?: BreadthDistribution) => void) {
  const controller = new AbortController()
  const { signal } = controller
  let pending = false
  async function refresh() {
    if (pending) return
    pending = true
    try {
      const data = await fetchJson<BreadthDistribution>('/api/breadth/distribution', signal)
      if (!signal.aborted) update(data)
    } catch {
      if (!signal.aborted) update()
    } finally {
      pending = false
    }
  }
  void refresh()
  const timer = polling ? setInterval(refresh, 5000) : undefined
  return () => {
    clearInterval(timer)
    controller.abort()
  }
}
