import { chartTitles, copy } from '../copy'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ReviewCandles } from '../charts/ReviewCandles'
import type { MarketView } from '../market/market-sync'
import type { Candle } from '../contract'
import { fetchApi, payloadBytes, recordCacheLookup, setCacheBytes } from '../telemetry'
import { reviewCharts } from '../market/market-sync'
import '../styles/review.css'

let cachedDays: { rows: Candle[]; expires: number } | undefined

export function Review({
  anchor,
  selected,
  onSelect,
  onClose,
}: {
  anchor: HTMLButtonElement
  selected?: string
  onSelect: (snapshot: MarketView) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [candles, setCandles] = useState<Candle[]>(() => {
    const rows = cachedDays && cachedDays.expires > performance.now() ? cachedDays.rows : []
    recordCacheLookup('reviewDays', rows.length > 0)
    return rows
  })
  const [query, setQuery] = useState<{ date?: string }>({})
  const [failed, setFailed] = useState(false)
  function load(date?: string) {
    setFailed(false)
    setQuery({ date })
  }

  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    function position() {
      const rect = anchor.getBoundingClientRect()
      const left = rect.left + (rect.width - element.offsetWidth) / 2
      element.style.left = `${Math.max(12, Math.min(left, window.innerWidth - element.offsetWidth - 12))}px`
      element.style.setProperty('--review-top', `${rect.bottom + 8}px`)
    }
    position()
    window.addEventListener('resize', position)
    return () => {
      window.removeEventListener('resize', position)
      element.close()
    }
  }, [anchor])

  useEffect(() => {
    if (!query.date && candles.length) return
    const request = new AbortController()
    const url = query.date ? `/api/state/${query.date}` : '/api/candles/sh000001?review=true'
    void fetchApi(url, { signal: request.signal })
      .then(async response => {
        if (!response.ok) throw new Error(String(response.status))
        const result = await response.json()
        if (request.signal.aborted) return
        if (query.date) {
          const snapshot = await reviewCharts(result, request.signal)
          if (!request.signal.aborted) onSelect(snapshot)
        } else {
          cachedDays = { rows: result, expires: performance.now() + 300_000 }
          setCacheBytes('reviewDays', payloadBytes(JSON.stringify(result)))
          setCandles(result)
        }
      })
      .catch(() => {
        if (!request.signal.aborted) setFailed(true)
      })
    return () => request.abort()
  }, [query, onSelect, candles.length])

  const date = query.date ?? candles.find(candle => candle.date === selected)?.date ?? candles.at(-1)?.date
  return (
    <dialog ref={dialog} className='review-dialog' aria-labelledby='review-title' onCancel={onClose}>
      <div>
        <header>
          <h2 id='review-title'>上证指数 · {chartTitles.candles}</h2>
          <span role='status'>
            {failed ? (
              <>
                {copy.historyUnavailable}
                <button onClick={() => load(query.date)}>{copy.retry}</button>
              </>
            ) : query.date ? (
              copy.loading
            ) : null}
          </span>
          <button aria-label='关闭复盘选日' onClick={onClose}>
            ×
          </button>
        </header>
        {!date && !failed && (
          <div className='review-loading' role='status'>
            <span className='anomaly-spinner' aria-hidden='true' />
            {copy.loading}
          </div>
        )}
        {date && <ReviewCandles kind='index' candles={candles} selected={date} onSelect={load} />}
      </div>
    </dialog>
  )
}
