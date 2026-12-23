import { marketNow } from './market-time.ts'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { MarketView } from './market-sync'
import type { Notice, Rule } from './alert-engine'
import { EtfAnnouncements, overlay, type EtfData } from './etf'
import { fetchSeries } from './intraday'
import { tradingMinute, tradingSessions } from './charts/geometry'

export function useEtfs(snapshot: MarketView | undefined, connected: boolean, rules: Rule[],
  notify: (notices: Notice[]) => void) {
  const [result, setResult] = useState<{ date: string; data: EtfData }>()
  const date = snapshot?.trade_date
  const configured = useMemo(() => rules.filter(rule => rule.kind === 'etf'), [rules])
  const symbols = useMemo(() => configured.map(rule => rule.symbol).sort().join(','), [configured])
  const announcements = useRef(new EtfAnnouncements())
  const data = result?.date === date ? result?.data : undefined
  const currentData = useEffectEvent(() => data ?? {})
  // Wait for closed bars, using the existing market stream as the only clock.
  const tick = snapshot?.phase === 'open'
    ? Math.floor((Date.parse(snapshot.generated_at) - 3000) / 60_000) : snapshot?.phase
  useEffect(() => { announcements.current = new EtfAnnouncements() }, [connected, date])
  useEffect(() => {
    if (!symbols || !date) return
    const controller = new AbortController()
    const groups: string[][] = []
    const codes = symbols.split(',')
    while (codes.length) groups.push(codes.splice(0, 64))
    let retry: number | undefined
    async function load() {
      const base = currentData()
      const batches = await Promise.all(groups.map(group =>
        fetchSeries(date!, group, { signal: controller.signal, previous: base, source: 'ETF' })))
      if (controller.signal.aborted) return
      const data: EtfData = {}
      for (const batch of batches) for (const [key, line] of Object.entries(batch)) {
        if (line.kind === 'etf') data[key] = line
      }
      setResult({ date: date!, data })
      // A session close or a slow publisher can trail the first fetch after :00.
      if (!connected || retry !== undefined) return
      const minutes = (marketNow() / 60_000 + 480) % 1440
      const expected = Math.min(tradingSessions.mainland.duration, Math.max(0, Math.floor(tradingMinute(minutes))))
      if (expected && Object.values(data).some(day => (day.points.at(-1)?.index ?? -1) + 1 < expected)) {
        retry = window.setTimeout(refresh, 8000)
      }
    }
    function refresh() {
      void load().catch(() => { if (!controller.signal.aborted) announcements.current = new EtfAnnouncements() })
    }
    refresh()
    return () => {
      controller.abort()
      window.clearTimeout(retry)
    }
  }, [date, symbols, tick, connected])
  const events = useMemo(() => overlay(configured, data ?? {}), [configured, data])
  const announce = useEffectEvent(() => {
    if (connected && date && data) notify(announcements.current.update(configured, data, date, marketNow(), events))
  })
  // Reuse the chart's computed episodes. Editing thresholds alone must not announce old bars.
  useEffect(() => { announce() }, [data])
  return { data, events }
}
