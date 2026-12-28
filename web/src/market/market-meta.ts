import type { MarketMeta } from '../contract'

// The entry point loads the calendar before importing the dashboard.
export let marketMeta: MarketMeta

export function setMarketMeta(meta: MarketMeta) {
  marketMeta = meta
}
