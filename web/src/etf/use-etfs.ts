import { useEffect, useEffectEvent, useState } from 'react'
import type { EtfFrame } from '../contract'
import { etfOverlay, type EtfOverlay } from './etf'
import { watchEtfActivity } from './etf-minutes'
import { fetchJson } from '../fetch-json'
import type { MarketView } from '../market/market-sync'

const empty = etfOverlay('', [])

export function useEtfs(snapshot: MarketView | undefined, mode: 'live' | 'offline' | 'review', detect?: (analysis?: EtfOverlay) => void) {
  const [result, setResult] = useState(empty)
  const date = snapshot?.trade_date
  const announce = useEffectEvent((data?: EtfOverlay) => detect?.(data))
  useEffect(() => {
    if (!date || mode === 'offline') return
    if (mode === 'review') {
      const controller = new AbortController()
      void fetchJson<EtfFrame>('/api/etf-activity?trade_date=' + date, controller.signal)
        .then(frame => setResult(etfOverlay(date, frame.rows, true, undefined, frame.surges)))
        .catch(error => {
          if (!controller.signal.aborted) console.warn('宽基放量复盘加载失败', error)
        })
      return () => controller.abort()
    }
    return watchEtfActivity(date, frame => {
      if (!frame) return announce()
      const overlay = etfOverlay(date, frame.rows, false, undefined, frame.surges)
      setResult(overlay)
      announce(overlay)
    })
  }, [date, mode])
  return result.date === date ? result : empty
}
