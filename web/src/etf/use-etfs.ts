import { useEffect, useEffectEvent, useState } from 'react'
import { etfOverlay, type EtfOverlay } from './etf'
import { watchEtfActivity } from './etf-minutes'
import { marketFrame } from '../market/market-time'

const empty = etfOverlay('', [])

/** 实盘时订阅放量异动并交给报警检测，离线时停止请求。 */
export function useEtfs(date: string | null | undefined, detect: (analysis?: EtfOverlay) => void) {
  const [result, setResult] = useState(empty)
  const announce = useEffectEvent((data?: EtfOverlay) => detect(data))
  useEffect(() => {
    if (!date) return
    const display = marketFrame<EtfOverlay>(setResult)
    const stop = watchEtfActivity(date, frame => {
      if (!frame) return announce()
      const overlay = etfOverlay(date, frame.rows, frame.surges)
      display.push(overlay)
      announce(overlay)
    })
    return () => {
      stop()
      display.cancel()
    }
  }, [date])
  return result.date === date ? result : empty
}
