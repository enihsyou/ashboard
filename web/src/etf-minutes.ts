import { dayMs, minute, shanghaiOffset, volumeBatchSize, volumePublishDelay, volumeRetryDelay } from './alert-constants.ts'
import { tradingMinute, tradingSessions } from './charts/geometry.ts'
import type { EtfData } from './etf'
import { fetchSeries } from './intraday.ts'
import { marketNow } from './market-time.ts'

export type EtfMode = 'live' | 'offline' | 'review'

export function watchEtfMinutes(date: string, symbols: string, mode: EtfMode, open: boolean,
  previous: EtfData, receive: (data?: EtfData) => void) {
  const controller = new AbortController()
  const groups: string[][] = []
  const codes = symbols.split(',')
  while (codes.length) groups.push(codes.splice(0, volumeBatchSize))
  let timer: number | undefined

  async function refresh(retry = false) {
    const batches = await Promise.all(groups.map(group =>
      fetchSeries(date, group, { signal: controller.signal, previous, review: mode === 'review' }))).catch(() => undefined)
    if (controller.signal.aborted) return
    if (batches) {
      const data: EtfData = {}
      for (const batch of batches) for (const [key, line] of Object.entries(batch)) {
        if (line.kind === 'etf') data[key] = line
      }
      previous = data
      receive(data)
    } else receive()
    if (mode !== 'live') return
    // Align to the server clock, even when the market stream has no new quotes.
    const now = marketNow()
    const next = minute - (now - volumePublishDelay) % minute
    const clock = ((now + shanghaiOffset) % dayMs) / minute
    const expected = Math.min(tradingSessions.mainland.duration, Math.floor(tradingMinute(clock)))
    const late = !retry && batches && Object.values(previous).some(day => (day.points.at(-1)?.index ?? -1) + 1 < expected)
    if (late && (!open || volumeRetryDelay < next)) {
      timer = window.setTimeout(() => void refresh(true), volumeRetryDelay)
    } else if (open) timer = window.setTimeout(() => void refresh(), next)
  }

  void refresh()
  return () => {
    controller.abort()
    window.clearTimeout(timer)
  }
}
