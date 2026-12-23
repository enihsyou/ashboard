import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { analyzeEtfs, type EtfAnalysis, type EtfData } from './etf'
import { watchEtfMinutes } from './etf-minutes'
import type { MarketView } from './market-sync'
import type { SubscriptionPlan } from './subscription-plan'

export function useEtfs(snapshot: MarketView | undefined, connected: boolean, plan: SubscriptionPlan,
  detect?: (analysis?: EtfAnalysis) => void) {
  const [result, setResult] = useState<{ date: string; data: EtfData }>()
  const date = snapshot?.trade_date
  const phase = snapshot?.phase
  const { etfSymbols: symbols, book: { volumes } } = plan
  const data = result?.date === date ? result?.data : undefined
  const currentData = useEffectEvent(() => data ?? {})
  const reset = useEffectEvent(() => detect?.())
  useEffect(() => {
    if (!symbols || !date) return reset()
    return watchEtfMinutes(date, symbols, connected, phase === 'open', currentData(), fresh => {
      if (fresh) setResult({ date, data: fresh })
      else reset()
    })
  }, [date, symbols, phase, connected])
  const events = useMemo(() => analyzeEtfs(volumes, data ?? {}), [volumes, data])
  const announce = useEffectEvent(() => detect?.(events))
  // A draft change or a reconnect must not advance the baseline on a cached bar.
  useEffect(() => { if (data) announce() }, [data])
  return events
}
