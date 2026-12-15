import { digitChanges, rollDuration } from './number-roll.ts'
import type { Quote } from './contract'
import type { WatchStock } from './stock-catalog'
import { formatDelta, formatPrice } from './presentation.ts'
import type { pipPages } from './pip-pages'

const width = 390
const rowHeight = 36
const scale = 3

export type PipScheme = 'light' | 'dark'
const palettes = {
  light: { surface: '#fff', ink: '#1c2027', rule: '#e5e7eb', baseline: '#a2a9b4', up: '#c3323c', down: '#08794e' },
  dark: { surface: '#191b1f', ink: '#edeff2', rule: '#30343b', baseline: '#626975', up: '#ff777e', down: '#56cd98' },
}

function sparkline(ctx: CanvasRenderingContext2D, quote: Quote, y: number, baseline: string) {
  const x = 94
  const span = 86
  const base = quote.previous_close
  if (!base || !quote.points.length) return
  const prices = quote.points.map(point => point.price)
  if (quote.price != null) prices.push(quote.price)
  const range = Math.max(.01, ...prices.map(price => Math.abs(price - base)))
  ctx.lineWidth = 1
  ctx.strokeStyle = baseline
  ctx.setLineDash([2, 2])
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x + span, y)
  ctx.stroke()
  ctx.setLineDash([])
  ctx.lineWidth = 1.5
  ctx.strokeStyle = ctx.fillStyle
  ctx.beginPath()
  prices.forEach((price, i) => ctx.lineTo(x + span * i / Math.max(1, prices.length - 1), y - 11 * (price - base) / range))
  ctx.stroke()
}

export type PipRoll = { before: Quote; start: number }

function drawNumber(ctx: CanvasRenderingContext2D, text: string, previous: string, x: number, y: number,
  maxWidth: number, direction: number, elapsed: number) {
  if (!direction || previous === text || previous === '—' || text === '—') {
    ctx.fillText(text, x, y, maxWidth)
    return false
  }
  const changes = digitChanges(previous, text)
  if (!changes.length || elapsed >= rollDuration + changes.at(-1)!.delay) {
    ctx.fillText(text, x, y, maxWidth)
    return false
  }
  ctx.save()
  ctx.beginPath()
  ctx.rect(x - maxWidth, y - 13, maxWidth, 26)
  ctx.clip()
  ctx.translate(x, y)
  ctx.scale(Math.min(1, maxWidth / ctx.measureText(text).width), 1)
  let index = 0
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!
    const right = -ctx.measureText(text.slice(i + 1)).width
    const digit = /\d/.test(char)
    const change = digit && changes.at(-1)?.index === index ? changes.pop() : undefined
    if (digit) index++
    if (!change) ctx.fillText(char, right, 0)
    else {
      const t = Math.max(0, Math.min(1, (elapsed - change.delay) / rollDuration))
      const offset = direction * 26 * (1 - t) ** 2
      ctx.fillText(change.before, right, offset - direction * 26)
      ctx.fillText(char, right, offset)
    }
  }
  ctx.restore()
  return true
}

export function sizePipCanvas(canvas: HTMLCanvasElement, { pinned, pages }: ReturnType<typeof pipPages>) {
  // Safari resizes the system window when the source aspect ratio changes.
  // Keep a single height across all pages, including a partial final page.
  const rows = pinned.length + Math.max(0, ...pages.map(items => items.length))
  const height = rows * rowHeight + 4
  if (canvas.width !== width * scale) canvas.width = width * scale
  if (canvas.height !== height * scale) canvas.height = height * scale
  return height
}

export function drawPip(canvas: HTMLCanvasElement, layout: ReturnType<typeof pipPages>,
  quotes: Map<string, Quote>, index: number, scheme: PipScheme, progress = 0,
  rolls?: Map<string, PipRoll>, now = performance.now()) {
  const palette = palettes[scheme]
  const { pinned, pages } = layout
  let animating = false
  const page = pages[index] ?? []
  const next = pages[(index + 1) % pages.length] ?? []
  const height = sizePipCanvas(canvas, layout)
  const ctx = canvas.getContext('2d', { alpha: false })!
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  ctx.fillStyle = palette.surface
  ctx.fillRect(0, 0, width, height)
  ctx.textBaseline = 'middle'
  ctx.fillStyle = palette.rule
  const visibleRows = pinned.length + (progress ? Math.max(page.length, next.length) : page.length)
  for (let row = 1; row < visibleRows; row++) ctx.fillRect(10, 2 + row * rowHeight, width - 20, .7)
  ctx.font = '400 15px "MiSans VF", "PingFang SC", system-ui, sans-serif'
  function drawRows(stocks: WatchStock[], start: number, offset: number) {
    ctx.save()
    ctx.translate(offset, 0)
    stocks.forEach(({ symbol, name }, i) => {
      const y = 2 + (start + i + .5) * rowHeight
      const q = quotes.get(symbol)
      const color = !q?.change ? palette.ink : q.change > 0 ? palette.up : palette.down
      ctx.textAlign = 'left'
      ctx.fillStyle = palette.ink
      ctx.fillText(name, 10, y, 78)

      ctx.textAlign = 'right'
      ctx.fillStyle = color
      const price = formatPrice(q?.price)
      const roll = rolls?.get(symbol)
      const before = roll?.before
      const elapsed = roll ? now - roll.start : 0
      const direction = q?.price != null && before?.price != null ? Math.sign(q.price - before.price) : 0
      const priceMoving = drawNumber(ctx, price, formatPrice(before?.price), 248, y, 60, direction, elapsed)
      if (q) sparkline(ctx, q, y, palette.baseline)

      const pctMoving = drawNumber(ctx, formatDelta(q?.change_pct, '%'), formatDelta(before?.change_pct, '%'),
        318, y, 62, direction, elapsed)
      const deltaMoving = drawNumber(ctx, formatDelta(q?.change), formatDelta(before?.change),
        380, y, 54, direction, elapsed)
      if (priceMoving || pctMoving || deltaMoving) animating = true
      else rolls?.delete(symbol)
    })
    ctx.restore()
  }
  drawRows(pinned, 0, 0)
  drawRows(page, pinned.length, -progress * width)
  if (progress) drawRows(next, pinned.length, (1 - progress) * width)
  return animating
}
