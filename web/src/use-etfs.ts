import { useEffect, useEffectEvent, useState } from 'react'
import type { EtfActivity } from './contract'
import { etfOverlay, type EtfOverlay } from './etf'
import { watchEtfActivity } from './etf-minutes'
import { fetchJson } from './fetch-json'
import type { MarketView } from './market-sync'

const empty = etfOverlay('', [])

export function useEtfs(snapshot: MarketView | undefined, mode: 'live' | 'offline' | 'review',
  detect?: (analysis?: EtfOverlay) => void) {
  const [result, setResult] = useState(empty)
  const date = snapshot?.trade_date
  const announce = useEffectEvent((data?: EtfOverlay) => detect?.(data))
  useEffect(() => {
    if (!date || mode === 'offline') return
    if (mode === 'review') {
      const controller = new AbortController()
      void fetchJson<EtfActivity[]>('/api/etf-activity?trade_date=' + date, controller.signal)
        .then(rows => setResult(etfOverlay(date, rows, true)))
        .catch(error => { if (!controller.signal.aborted) console.warn('宽基放量复盘加载失败', error) })
      return () => controller.abort()
    }
    return watchEtfActivity(date, rows => {
      if (!rows) return announce()
      const overlay = etfOverlay(date, rows)
      setResult(overlay)
      announce(overlay)
    })
  }, [date, mode])
  return result.date === date ? result : empty
}
