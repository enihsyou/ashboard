import { copy } from '../copy.ts'
import type { Feed, LoadState } from '../contract'

export function feedLoadState(feed?: Feed): LoadState {
  if (!feed || feed.state === 'loading') return 'loading'
  return feed.state === 'unavailable' ? 'failed' : 'ready'
}

/** 为空内容选择提示。数据已就绪时优先使用传入的空态文案，避免断线覆盖有效空结果。 */
export function loadMessage(state: LoadState, empty: string, streamFailed = false) {
  if (state === 'ready') return empty
  return state === 'failed' || streamFailed ? copy.loadFailed : copy.loading
}

// Feed.scope 沿用后端 MARKET_SCOPE 和行情源名称，只有完整的默认范围省略标注。
const mainlandScope = '沪深'

export function feedLabel(feed?: Feed) {
  return feed?.scope === mainlandScope ? '' : (feed?.scope ?? '')
}
