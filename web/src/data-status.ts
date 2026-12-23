import { createContext } from 'react'
import type { Feed, LoadState } from './contract'

export const StreamFailed = createContext(false)

export function feedLoadState(feed?: Feed): LoadState {
  if (!feed || feed.state === 'loading') return 'loading'
  return feed.state === 'unavailable' ? 'failed' : 'ready'
}

export function loadMessage(state: LoadState, empty: string, streamFailed = false) {
  if (state === 'ready') return empty
  return state === 'failed' || streamFailed ? '加载失败' : '加载中'
}
