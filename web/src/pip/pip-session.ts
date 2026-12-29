import { recordPipFrame } from '../telemetry.ts'
import { loadQuotes, securitySeries, subscribeView, type SecurityView } from '../securities/security-series.ts'
import { drawPip, slideDuration, type PipQuote, type PipRoll, type PipScheme } from './pip-canvas.ts'
import type { pipPages } from './pip-pages'

type Layout = ReturnType<typeof pipPages>
const priceInterval = 1000 / 30

export function createPipSession(canvas: HTMLCanvasElement, day: string, live: boolean) {
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  let layout: Layout
  let scheme: PipScheme
  let stopQuotes: (() => void) | undefined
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
    const progress = slideStart == null ? 0 : reducedMotion?.matches ? 1 : Math.min(1, (now - slideStart) / slideDuration(layout, index))
    const nextFrameDelay = drawPip(canvas, layout, quotes, index, scheme, progress, rolls, now)
    recordPipFrame(performance.now() - now)
    if (progress === 1) {
      slideStart = undefined
      index = (index + 1) % layout.pages.length
      prepare()
    }
    if (slideStart != null) invalidate(16)
    else if (nextFrameDelay != null) invalidate(Math.max(priceInterval, nextFrameDelay))
  }

  function invalidate(delay = priceInterval) {
    const at = performance.now() + delay
    if (at >= frameAt) return
    clearTimeout(frame)
    frameAt = at
    frame = window.setTimeout(draw, delay)
  }

  function display({ symbol, quote, points, previousClose }: SecurityView) {
    const price = quote?.price ?? points.at(-1)?.price
    if (price == null) return
    const old = quotes.get(symbol)
    quotes.set(symbol, {
      price,
      points,
      previous_close: previousClose ?? null,
      change: quote?.change ?? null,
      change_pct: quote?.change_pct ?? null,
    })
    const { pinned, pages } = layout
    // The transition renders current quotes directly. Only pins keep their own price animation.
    if (!pinned.some(s => s.symbol === symbol) && (slideStart != null || !pages[index]!.some(s => s.symbol === symbol))) return
    if (old?.price != null && old.price !== price && !reducedMotion?.matches) {
      rolls.set(symbol, { before: old, start: performance.now() })
    }
    invalidate()
  }

  function prepare() {
    const { pinned, pages } = layout
    const next = pages.length > 1 ? pages[(index + 1) % pages.length]! : []
    const visible = new Set([...pinned, ...pages[index]!, ...next].map(security => security.symbol))
    if (live) {
      stopQuotes?.()
      stopQuotes = subscribeView(day, { source: 'pip', symbols: [...pinned, ...pages.flat()].map(item => item.symbol), visible })
    }
    for (const [symbol, unsubscribe] of subscriptions) {
      if (visible.has(symbol)) continue
      unsubscribe()
      subscriptions.delete(symbol)
    }
    for (const symbol of visible) {
      if (!subscriptions.has(symbol)) {
        subscriptions.set(symbol, securitySeries(day, symbol).subscribe(live ? 'passive' : 'once', display))
      }
    }
    // Give the stream's initial batch a chance to arrive before requesting missing quotes.
    clearTimeout(snapshotTimer)
    const snapshot = () => {
      const unchecked = [...visible].filter(symbol => !checked.has(symbol))
      void loadQuotes(day, unchecked)
        .then(() => {
          for (const symbol of unchecked) {
            if (quotes.get(symbol)?.change_pct != null) checked.add(symbol)
          }
        })
        .catch(() => {})
    }
    if (live) snapshotTimer = window.setTimeout(snapshot, 3000)
    else snapshot()
  }

  function update(next: Layout, nextScheme: PipScheme) {
    scheme = nextScheme
    if (layout === next) return draw()
    layout = next
    const { pages } = layout
    index = Math.min(index, pages.length - 1)
    slideStart = undefined
    clearInterval(rotate)
    prepare()
    draw()
    if (pages.length > 1)
      rotate = window.setInterval(() => {
        for (const security of pages[index]!) rolls.delete(security.symbol)
        slideStart = performance.now()
        invalidate(16)
      }, 8000)
  }

  function stop() {
    stopQuotes?.()
    for (const unsubscribe of subscriptions.values()) unsubscribe()
    clearTimeout(snapshotTimer)
    clearInterval(rotate)
    clearTimeout(frame)
  }
  return { update, stop }
}
