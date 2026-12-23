import { diffSeriesPoints, linearScale } from './charts/kernel.ts'
import { pipDrawingStats } from './performance-sample.ts'
import { marketDigitChanges, marketRollDuration, sampleDigitRoll } from './number-roll.ts'
import type { SecurityRef, Quote, PricePoint } from './contract'
import { priceDecimals } from './stock-catalog.ts'
import { formatDelta, formatPrice } from './presentation.ts'
import type { pipPages } from './pip-pages'
import { chartDomain, intradayPriceRange, minuteOfDay, tradingMinute, tradingSessions } from './charts/geometry.ts'

const width = 390
const rowHeight = 36
const sparkLeft = 94
const sparkRight = 180
const sparkHalfHeight = rowHeight / 2 - 3
const numberLeft = 184
const digitClipHalf = 13
const digitTravel = digitClipHalf * 2
const flashHold = 1000
const flashFadeOut = 272
const flashDuration = flashHold + flashFadeOut

export type PipScheme = 'light' | 'dark'
const palettes = {
  light: { surface: '#fff', ink: '#1c2027', rule: '#e5e7eb', baseline: '#a2a9b4', up: '#c3323c', down: '#08794e' },
  dark: { surface: '#191b1f', ink: '#edeff2', rule: '#30343b', baseline: '#626975', up: '#ff777e', down: '#56cd98' },
}

type Line = {
  points: PipQuote['points']
  low: number
  high: number
  priceY: (price: number) => number
  history: Path2D
  path: Path2D
}

type DrawingStats = ReturnType<typeof pipDrawingStats>

function samePrice(a: PricePoint, b: PricePoint) {
  return a === b || (a.time === b.time && a.price === b.price)
}

function pricePath(points: PipQuote['points'], old: Line | undefined, stats: DrawingStats): Line {
  if (old?.points === points) {
    if (stats) stats.pathReuses++
    return old
  }

  // A minute refresh can correct earlier closes. Animation frames never scan the points.
  const last = points.length - 1
  const [low, high] = chartDomain(intradayPriceRange(points)!, undefined, 0)
  const { duration } = tradingSessions.mainland
  const priceY = linearScale(low, high, sparkHalfHeight, -sparkHalfHeight)
  const timeX = linearScale(0, duration, sparkLeft, sparkRight)
  function append(path: Path2D, i: number) {
    const { time, price } = points[i]!
    const position = Math.max(0, Math.min(duration, tradingMinute(minuteOfDay(time))))
    const x = timeX(position)
    const y = priceY(price)
    if (!last) path.arc(x, y, 1, 0, 2 * Math.PI)
    else if (!i) path.moveTo(x, y)
    else path.lineTo(x, y)
  }
  let history: Path2D
  if (old && old.low === low && old.high === high && diffSeriesPoints(old.points, points, samePrice) !== 'rebuild') {
    history = old.history
    if (stats) stats.tailUpdates++
  } else {
    history = new Path2D()
    for (let i = 0; i < last; i++) append(history, i)
    if (stats) stats.pathBuilds++
  }
  const path = new Path2D(history)
  append(path, last)
  return { points, low, high, priceY, history, path }
}

function sparkline(ctx: CanvasRenderingContext2D, quote: PipQuote, y: number, baseline: string,
  lines: Map<string, Line>, symbol: string, stats: DrawingStats) {
  const base = quote.previous_close
  if (!quote.points.length) return
  const line = pricePath(quote.points, lines.get(symbol), stats)
  lines.set(symbol, line)
  if (base != null && base >= line.low && base <= line.high) {
    const baselineY = y + line.priceY(base)
    ctx.lineWidth = 1
    ctx.strokeStyle = baseline
    ctx.setLineDash([2, 2])
    ctx.beginPath()
    ctx.moveTo(sparkLeft, baselineY)
    ctx.lineTo(sparkRight, baselineY)
    ctx.stroke()
    ctx.setLineDash([])
  }
  ctx.lineWidth = 1.5
  ctx.strokeStyle = ctx.fillStyle
  ctx.save()
  ctx.translate(0, y)
  if (quote.points.length === 1) ctx.fill(line.path)
  else ctx.stroke(line.path)
  ctx.restore()
}

export type PipQuote = Pick<Quote, 'price' | 'previous_close' | 'change' | 'change_pct' > & { points: PricePoint[] }
export type PipRoll = { before: PipQuote; start: number }

function drawNumber(ctx: CanvasRenderingContext2D, text: string, previous: string, x: number, y: number,
  maxWidth: number, direction: number, elapsed: number) {
  const changes = direction && previous !== text && previous !== '—' && text !== '—'
    ? marketDigitChanges(previous, text) : []
  const moving = changes.length > 0 && elapsed < marketRollDuration + changes.at(-1)!.delay
  const natural = ctx.measureText(text).width
  const fit = Math.min(1, maxWidth / natural)
  ctx.save()
  if (fit < 1) {
    ctx.translate(x, 0)
    ctx.scale(fit, 1)
    x = 0
  }
  // Keep the same shaped string and right edge throughout the roll. Only clip the moving digits.
  if (!moving) ctx.fillText(text, x, y)
  else {
    function fixedPart(left: number, right: number) {
      if (right <= left) return
      ctx.save()
      ctx.beginPath()
      ctx.rect(left, y - digitClipHalf, right - left, digitTravel)
      ctx.clip()
      ctx.fillText(text, x, y)
      ctx.restore()
    }
    const baseAlpha = ctx.globalAlpha
    let index = 0
    let left = x - natural
    for (let i = 0; i < text.length; i++) {
      if (!/\d/.test(text[i]!)) continue
      if (changes.at(-1)?.index !== index++) continue
      const change = changes.pop()!
      const start = x - ctx.measureText(text.slice(i)).width
      const right = x - ctx.measureText(text.slice(i + 1)).width
      const { progress, enterAlpha, exitAlpha } = sampleDigitRoll(elapsed, change.delay)
      const offset = direction * digitTravel * (1 - progress)
      ctx.save()
      ctx.beginPath()
      ctx.rect(start, y - digitClipHalf, right - start, digitTravel)
      ctx.clip()
      if (change.before && exitAlpha > 0) {
        ctx.globalAlpha = baseAlpha * exitAlpha
        ctx.fillText(change.before, right, y + offset - direction * digitTravel)
      }
      if (enterAlpha > 0) {
        ctx.globalAlpha = baseAlpha * enterAlpha
        ctx.fillText(text, x, y + offset)
      }
      ctx.restore()
      fixedPart(left, start)
      left = right
    }
    fixedPart(left, x)
  }
  ctx.restore()
  return moving
}

const exitDuration = 115
const rowDuration = 300
const stagger = 46

export function slideDuration(layout: ReturnType<typeof pipPages>, index: number) {
  const { pages } = layout
  const count = Math.max(pages[index]!.length, pages[(index + 1) % pages.length]!.length)
  return rowDuration + (count - 1) * stagger
}

export function sizePipCanvas(canvas: HTMLCanvasElement, { pinned, pages }: ReturnType<typeof pipPages>) {
  // Safari resizes the system window when the source aspect ratio changes.
  // Keep a single height across all pages, including a partial final page.
  const rows = pinned.length + Math.max(0, ...pages.map(items => items.length))
  const height = rows * rowHeight + 4
  const scale = /iPhone/.test(navigator.userAgent) ? 3 : Math.min(3, globalThis.devicePixelRatio ?? 1)
  const w = Math.round(width * scale)
  const h = Math.round(height * scale)
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  return height
}

type Frame = {
  layout: ReturnType<typeof pipPages>
  scheme: PipScheme
  index: number
  width: number
  slideMs?: number
  lines: Map<string, Line>
  rows: Map<string, { quote?: PipQuote; roll?: PipRoll; moving: boolean }>
}
const frames = new WeakMap<HTMLCanvasElement, Frame>()

export function drawPip(canvas: HTMLCanvasElement, layout: ReturnType<typeof pipPages>,
  quotes: Map<string, PipQuote>, index: number, scheme: PipScheme, progress = 0,
  rolls?: Map<string, PipRoll>, now = performance.now()) {
  const palette = palettes[scheme]
  const { pinned, pages } = layout
  let nextFrameDelay: number | undefined
  const page = pages[index] ?? []
  const height = sizePipCanvas(canvas, layout)
  const ctx = canvas.getContext('2d', { alpha: false })!
  const scale = canvas.width / width
  const sy = canvas.height / height
  ctx.setTransform(scale, 0, 0, sy, 0, 0)
  const previous = frames.get(canvas)
  const full = !rolls || previous?.layout !== layout || previous.index !== index ||
    previous.scheme !== scheme || previous.width !== canvas.width
  const frame: Frame = !full ? previous : {
    layout, scheme, index, width: canvas.width, rows: new Map(),
    lines: previous?.layout === layout ? previous.lines : new Map(),
  }
  frames.set(canvas, frame)
  const stats = rolls ? pipDrawingStats() : undefined
  if (full) {
    if (stats) {
      stats.fullFrames++
      stats.pixels += canvas.width * canvas.height
    }
    ctx.fillStyle = palette.surface
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = palette.rule
    const visibleRows = pinned.length + page.length
    for (let row = 1; row < visibleRows; row++) ctx.fillRect(10, 2 + row * rowHeight, width - 20, .7)
  }
  ctx.textBaseline = 'middle'
  ctx.font = '400 15px "MiSans VF", "PingFang SC", system-ui, sans-serif'
  function drawRows(stocks: SecurityRef[], start: number, sliding = false) {
    ctx.save()
    stocks.forEach(({ symbol, name, kind }, i) => {
      const y = 2 + (start + i + .5) * rowHeight
      const q = quotes.get(symbol)
      const color = !q?.change ? palette.ink : q.change > 0 ? palette.up : palette.down
      const roll = sliding ? undefined : rolls?.get(symbol)
      const old = frame.rows.get(symbol)
      const unchanged = !sliding && !full && old && old.quote === q && old.roll === roll
      if (unchanged && !roll) return
      const before = roll?.before
      const elapsed = roll ? now - roll.start : 0
      const direction = q?.price != null && before?.price != null ? Math.sign(q.price - before.price) : 0
      const flashing = direction !== 0 && elapsed < flashDuration
      // During the hold only the digits move. Keep the original fade deadline.
      const numbersOnly = unchanged && flashing && elapsed < flashHold
      if (numbersOnly && !old.moving) {
        nextFrameDelay = Math.min(nextFrameDelay ?? Infinity, flashHold - elapsed)
        return
      }
      const left = numbersOnly ? numberLeft : 0
      const top = Math.round((y - rowHeight / 2 + 1) * sy) / sy
      const bottom = Math.round((y + rowHeight / 2) * sy) / sy
      if (!full && !sliding) {
        ctx.fillStyle = palette.surface
        ctx.fillRect(left, top, width - left, bottom - top)
        if (stats) {
          stats.pixels += Math.round((width - left) * scale * (bottom - top) * sy)
          if (numbersOnly) stats.numberStrips++
          else stats.rows++
        }
      }
      if (flashing) {
        const gradient = ctx.createLinearGradient(0, 0, width, 0)
        gradient.addColorStop(0, 'transparent')
        gradient.addColorStop(1, direction > 0 ? palette.up : palette.down)
        ctx.fillStyle = gradient
        ctx.globalAlpha = .16 * Math.min(1, (flashDuration - elapsed) / flashFadeOut)
        ctx.fillRect(left, top, width - left, bottom - top)
        ctx.globalAlpha = 1
      }
      if (!numbersOnly) {
        ctx.textAlign = 'left'
        ctx.fillStyle = palette.ink
        ctx.fillText(name, 10, y, 78)
      }

      ctx.textAlign = 'right'
      ctx.fillStyle = color
      const fund = kind === 'etf'
      const priceText = (value?: number | null) => fund && value != null ? value.toFixed(priceDecimals(kind)) : formatPrice(value)
      const changeText = (value?: number | null) => fund && value != null
        ? (value > 0 ? '+' : '') + value.toFixed(priceDecimals(kind)) : formatDelta(value)
      const price = priceText(q?.price)
      const priceMoving = drawNumber(ctx, price, priceText(before?.price), 248, y, 60, direction, elapsed)
      if (q && !numbersOnly) sparkline(ctx, q, y, palette.baseline, frame.lines, symbol, stats)

      const pctMoving = drawNumber(ctx, formatDelta(q?.change_pct, '%'), formatDelta(before?.change_pct, '%'),
        318, y, 62, direction, elapsed)
      const deltaMoving = drawNumber(ctx, changeText(q?.change), changeText(before?.change),
        380, y, 54, direction, elapsed)
      const moving = priceMoving || pctMoving || deltaMoving
      frame.rows.set(symbol, { quote: q, roll: flashing ? roll : undefined, moving })
      if (moving) nextFrameDelay = 0
      else if (flashing) {
        const untilFade = Math.max(0, flashHold - elapsed)
        nextFrameDelay = Math.min(nextFrameDelay ?? untilFade, untilFade)
      } else rolls?.delete(symbol)
    })
    ctx.restore()
  }
  drawRows(pinned, 0)
  if (!progress) {
    drawRows(page, pinned.length)
    return nextFrameDelay
  }

  const next = (index + 1) % pages.length
  const incoming = pages[next]!
  const elapsed = progress * slideDuration(layout, index)
  const count = Math.max(page.length, incoming.length)
  for (let i = 0; i < count; i++) {
    const row = pinned.length + i
    const delay = i * stagger
    const local = elapsed - delay
    const outgoing = page[i]
    const entering = incoming[i]
    if (local < 0 && !full) continue
    if (!full && frame.slideMs != null && frame.slideMs >= delay + rowDuration) {
      if (entering) drawRows([entering], row)
      continue
    }
    const arriving = local >= exitDuration
    if (!outgoing && !arriving) continue
    if (!entering && (frame.slideMs ?? 0) >= delay + exitDuration && !full) continue
    const top = 2 + row * rowHeight
    ctx.fillStyle = palette.surface
    ctx.fillRect(0, top, width, rowHeight)
    if (stats) {
      stats.rows++
      stats.pixels += canvas.width * Math.round(rowHeight * sy)
    }
    if (outgoing) frame.rows.delete(outgoing.symbol)
    const stock = arriving ? entering : outgoing
    if (!stock) continue
    const t = arriving ? Math.min(1, (local - exitDuration) / (rowDuration - exitDuration)) : Math.max(0, local / exitDuration)
    const ease = t * t * (3 - 2 * t)
    const alpha = arriving ? ease : 1 - ease
    ctx.save()
    ctx.globalAlpha = alpha
    if (row) {
      ctx.fillStyle = palette.rule
      ctx.fillRect(10, top, width - 20, .7)
    }
    ctx.beginPath()
    ctx.rect(0, top + 1, width, rowHeight - 1)
    ctx.clip()
    ctx.translate(0, arriving ? 8 * (1 - ease) : -7 * ease)
    drawRows([stock], row, true)
    ctx.restore()
  }
  frame.slideMs = elapsed
  if (progress === 1) {
    frame.index = next
    frame.slideMs = undefined
  }
  return nextFrameDelay
}
