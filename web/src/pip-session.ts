import type { Quote } from './contract'
import { openApiStream } from './diagnostics.ts'
import { fetchJson } from './fetch-json.ts'
import { fetchIntraday } from './intraday.ts'
import { drawPip, type PipRoll, type PipScheme } from './pip-canvas.ts'
import type { pipPages } from './pip-pages'

type Layout = ReturnType<typeof pipPages>

export function createPipSession(canvas: HTMLCanvasElement, day: string, live: boolean) {
  let layout: Layout
  let scheme: PipScheme
  let symbols = ''
  let stream: EventSource | undefined
  const quotes = new Map<string, Quote>()
  const loaded = new Map<string, number>()
  const rolls = new Map<string, PipRoll>()
  const controller = new AbortController()
  const { signal } = controller
  let index = 0
  let frame: number | undefined
  let rotate: number | undefined
  let slideStart: number | undefined

  // Safari can suspend requestAnimationFrame in a background tab.
  function draw() {
    clearTimeout(frame)
    frame = undefined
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
    const moving = drawPip(canvas, layout, quotes, index, scheme, progress, rolls, live ? day : undefined, now)
    if (moving || slideStart != null) frame = window.setTimeout(draw, 16)
  }

  function invalidate() {
    frame ??= window.setTimeout(draw, 16)
  }

  // A preview includes the last quote even when the exchange has stopped pushing.
  async function load(symbol: string) {
    const last = loaded.get(symbol)
    if (last != null && (!live || Date.now() - last < 60_000)) return
    loaded.set(symbol, Date.now())
    try {
      if (quotes.has(symbol)) {
        const chart = await fetchIntraday(symbol, day, { signal })
        if (chart.kind !== 'price') return
        quotes.get(symbol)!.points = chart.points
      } else {
        const preview = await fetchJson<Quote>(`/api/alert-preview/${day}/${symbol}`, signal)
        // A push can arrive before the preview. Keep its newer price.
        quotes.set(symbol, { ...(quotes.get(symbol) ?? preview), points: preview.points })
      }
      invalidate()
    } catch {
      loaded.delete(symbol)
    }
  }

  function prepare() {
    const { pinned, pages } = layout
    const next = pages.length > 1 ? pages[(index + 1) % pages.length]! : []
    for (const stock of [...pinned, ...pages[index]!, ...next]) {
      void load(stock.symbol)
    }
  }

  function receive(event: MessageEvent) {
    const { pinned, pages } = layout
    const incoming = slideStart == null ? [] : pages[(index + 1) % pages.length]!
    for (const quote of JSON.parse(event.data) as Quote[]) {
      const old = quotes.get(quote.symbol)
      quotes.set(quote.symbol, { ...quote, points: old?.points ?? [] })
      if (old?.price === quote.price && old?.change === quote.change && old?.change_pct === quote.change_pct) continue
      if (!pinned.some(s => s.symbol === quote.symbol) && !pages[index]!.some(s => s.symbol === quote.symbol)
        && !incoming.some(s => s.symbol === quote.symbol)) continue
      if (old?.price != null && quote.price != null && old.price !== quote.price
        && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        rolls.set(quote.symbol, { before: old, start: performance.now() })
      }
      invalidate()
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
    draw()
    prepare()
    if (pages.length > 1) rotate = window.setInterval(() => {
      slideStart = performance.now()
      draw()
    }, 8000)
  }

  const retry = window.setInterval(prepare, 60_000)
  function stop() {
    stream?.close()
    controller.abort()
    clearInterval(retry)
    clearInterval(rotate)
    clearTimeout(frame)
  }
  return { update, stop }
}
