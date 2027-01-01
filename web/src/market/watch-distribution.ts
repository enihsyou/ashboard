import { afterMarketDelay } from './market-time.ts'
import type { BreadthDistribution } from '../contract'
import { fetchJson } from '../fetch-json.ts'

/** 立即拉取一次涨跌分布，失败时回调不带数据。关闭轮询仍会首拉，调用返回的函数可取消请求。 */
export function watchDistribution(polling: boolean, update: (data?: BreadthDistribution) => void) {
  const controller = new AbortController()
  const { signal } = controller
  let cancel: (() => void) | undefined
  async function refresh() {
    try {
      const data = await fetchJson<BreadthDistribution>('/api/breadth/distribution', signal)
      if (!signal.aborted) update(data)
    } catch {
      if (!signal.aborted) update()
    } finally {
      if (polling && !signal.aborted) cancel = afterMarketDelay(60_000, refresh)
    }
  }
  void refresh()
  return () => {
    cancel?.()
    controller.abort()
  }
}
