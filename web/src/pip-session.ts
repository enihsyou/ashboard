import type { Quote } from './contract'
import { openApiStream } from './diagnostics.ts'
import { measureWork, startTiming } from './performance-sample.ts'
import { loadQuotes, stockSeries, type StockView } from './stock-series.ts'
import { drawPip, type PipQuote, type PipRoll, type PipScheme } from './pip-canvas.ts'
import type { pipPages } from './pip-pages'

type Layout = ReturnType<typeof pipPages>
const frameInterval = 16

export function createPipSession(canvas: HTMLCanvasElement, day: string, live: boolean) {
  let layout: Layout
  let scheme: PipScheme
  let symbols = ''
  let stream: EventSource | undefined
  const quotes = new Map<string, PipQuote>()
  const checked = new Set<string>()
  const subscriptions = new Map<string, () => void>()
  const rolls = new Map<string, PipRoll>()
  let snapshotTimer: number | undefined
  let index = 0
  let frame: number | undefined
  let frameAt = Infinity
  let rotate: number | undefined
  let slideStart: number | undefined

  // Safari can suspend requestAnimationFrame in a background tab.
  function draw() {
    clearTimeout(frame)
    frameAt = Infinity
    const now = performance.now()
    let progress = 0
    if (slideStart != null) {
      const t = (now - slideStart) / 320
      if (t < 1) progress = 1 - (1 - t) ** 3
      else {
        slideStart = undefined
        index = (index + 1) % layout.pages.length
        prepare()
      }
    }
    const finish = startTiming('work', '画中画 Canvas')
    const nextFrameDelay = drawPip(canvas, layout, quotes, index, scheme, progress, rolls, now)
    finish?.('ok', canvas)
    if (slideStart != null) invalidate()
    else if (nextFrameDelay != null) invalidate(Math.max(frameInterval, nextFrameDelay))
  }

  function invalidate(delay = frameInterval) {
    const at = performance.now() + delay
    if (at >= frameAt) return
    clearTimeout(frame)
    frameAt = at
    frame = window.setTimeout(draw, delay)
  }

  function display({ symbol, quote, points, previousClose }: StockView) {
    const price = quote?.price ?? points.at(-1)?.price
    if (price == null) return
    const old = quotes.get(symbol)
    quotes.set(symbol, {
      price, points, previous_close: previousClose ?? null,
      change: quote?.change ?? null, change_pct: quote?.change_pct ?? null,
    })
    const { pinned, pages } = layout
    const incoming = slideStart == null ? [] : pages[(index + 1) % pages.length]!
    if (!pinned.some(s => s.symbol === symbol) && !pages[index]!.some(s => s.symbol === symbol)
      && !incoming.some(s => s.symbol === symbol)) return
    if (old?.price != null && old.price !== price
      && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      rolls.set(symbol, { before: old, start: performance.now() })
    }
    invalidate()
  }

  function prepare() {
    const { pinned, pages } = layout
    const next = pages.length > 1 ? pages[(index + 1) % pages.length]! : []
    const visible = new Set([...pinned, ...pages[index]!, ...next].map(stock => stock.symbol))
    for (const [symbol, unsubscribe] of subscriptions) {
      if (visible.has(symbol)) continue
      unsubscribe()
      subscriptions.delete(symbol)
    }
    for (const symbol of visible) {
      if (!subscriptions.has(symbol)) {
        subscriptions.set(symbol, stockSeries(day, symbol).subscribe(live, display))
      }
    }
    // Give the stream's initial batch a chance to arrive before requesting missing quotes.
    clearTimeout(snapshotTimer)
    const snapshot = () => {
      const unchecked = [...visible].filter(symbol => !checked.has(symbol))
      void loadQuotes(day, unchecked).then(() => {
        for (const symbol of unchecked) {
          if (quotes.get(symbol)?.change_pct != null) checked.add(symbol)
        }
      }).catch(() => {})
    }
    if (live) snapshotTimer = window.setTimeout(snapshot, 3000)
    else snapshot()
  }

  function receive(event: MessageEvent) {
    for (const quote of measureWork('SSE JSON 解析', () => JSON.parse(event.data) as Quote[])) {
      stockSeries(day, quote.symbol).receive(quote)
    }
  }

  function update(next: Layout, nextScheme: PipScheme) {
    scheme = nextScheme
    if (layout === next) return draw()
    layout = next
    const { pinned, pages } = layout
    index = Math.min(index, pages.length - 1)
    slideStart = undefined
    clearInterval(rotate)
    // Reordering or regrouping the same symbols must not reset their quote stream.
    const codes = [...pinned, ...pages.flat()].map(stock => stock.symbol).sort().join(',')
    if (live && codes !== symbols) {
      symbols = codes
      stream?.close()
      stream = openApiStream('/api/stock-quotes/events?symbols=' + symbols, 'message')
      stream.onmessage = receive
    }
    prepare()
    draw()
    if (pages.length > 1) rotate = window.setInterval(() => {
      slideStart = performance.now()
      draw()
    }, 8000)
  }

  function stop() {
    stream?.close()
    for (const unsubscribe of subscriptions.values()) unsubscribe()
    clearTimeout(snapshotTimer)
    clearInterval(rotate)
    clearTimeout(frame)
  }
  return { update, stop }
}
