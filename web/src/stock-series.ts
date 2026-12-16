import { beijingTime, minuteOfDay } from './charts/geometry.ts'
import type { PriceIntraday, PricePoint, Quote } from './contract'
import { recordCacheLookup } from './diagnostics.ts'
import { fetchJson } from './fetch-json.ts'
import { fetchIntraday } from './intraday.ts'

const interval = 30_000
const minimum = 5_000
const pool = new Map<string, StockSeries>()
let session = ''

export function stockSeries(day: string, symbol: string) {
  if (day !== session) {
    for (const entry of pool.values()) entry.stop()
    pool.clear()
    session = day
  }
  let entry = pool.get(symbol)
  if (!entry) {
    entry = new StockSeries(day, symbol)
    pool.set(symbol, entry)
  }
  return entry
}

export interface StockView {
  symbol: string
  points: PricePoint[]
  quote?: Quote
  previousClose?: number | null
  state: 'loading' | 'ready' | 'failed'
}

type Listener = (view: StockView) => void

class StockSeries {
  readonly day: string
  readonly symbol: string
  private chart?: PriceIntraday
  view: StockView
  loadingQuote = false
  private tail: PricePoint[] = []
  private listeners = new Map<Listener, boolean>()
  private timer?: number
  private pending?: Promise<void>
  private lastAttempt = -Infinity
  private next = -Infinity

  constructor(day: string, symbol: string) {
    this.day = day
    this.symbol = symbol
    this.view = { symbol, points: [], state: 'loading' }
  }

  subscribe(live: boolean, listener: Listener) {
    this.listeners.set(listener, live)
    listener(this.view)
    void this.read()
    this.schedule()
    return () => {
      this.listeners.delete(listener)
      this.schedule()
    }
  }

  stop() {
    this.listeners.clear()
    clearTimeout(this.timer)
  }

  private schedule() {
    clearTimeout(this.timer)
    if (this.pending || ![...this.listeners.values()].includes(true)) return
    const due = Math.max(this.next, this.lastAttempt + minimum)
    this.timer = window.setTimeout(() => void this.read(), Math.max(0, due - Date.now()))
  }

  async read() {
    const now = Date.now()
    const reuse = !!this.pending || now < this.next || now < this.lastAttempt + minimum
    recordCacheLookup('pendingCharts', reuse)
    if (!reuse) {
      this.lastAttempt = now
      this.next = Infinity
      this.pending = fetchIntraday(this.symbol, this.day, { previous: this.chart })
        .then(chart => {
          if (chart.kind !== 'price') return
          this.chart = chart
          const last = chart.points.at(-1)?.time ?? ''
          this.tail = this.tail.filter(point => point.time > last)
        })
        .catch(() => { /* Keep the last successful chart until the next refresh. */ })
        .finally(() => {
          this.pending = undefined
          // A minute transition during the request may already have queued an earlier read.
          if (this.next === Infinity) this.next = Date.now() + interval
          this.publish(this.view.quote, this.chart ? 'ready' : 'failed')
          this.schedule()
        })
    }
    await this.pending
    return this.chart?.points ?? []
  }

  receive(quote: Quote) {
    const stamp = quote.feed?.as_of
    const prior = this.view.quote?.feed?.as_of
    if (prior && (!stamp || stamp <= prior)) return
    const clock = stamp?.slice(11, 16)
    const trading = clock && ((clock >= '09:30' && clock < '11:30') || (clock >= '13:00' && clock < '15:00'))
    if (stamp?.startsWith(this.day) && clock && trading && quote.price != null) {
      // TDX labels a minute by its end. Synthetic points never enter the cursor baseline.
      const time = beijingTime(minuteOfDay(clock) + 1)
      const last = this.chart?.points.at(-1)?.time ?? ''
      const current = this.tail.at(-1)
      if (current?.time === time && current.price === quote.price && quote.previous_close === this.view.previousClose) {
        this.view = { ...this.view, quote }
        return
      }
      if (time >= last) {
        if (current?.time === time) this.tail.pop()
        else if (this.chart && time > last) {
          this.next = Date.now()
          this.schedule()
        }
        this.tail.push({ time, price: quote.price, leading_value: null, momentum: null, amount: null })
      }
    }
    this.publish(quote, this.view.state)
  }

  private publish(quote: Quote | undefined, state: StockView['state']) {
    const points = this.chart?.points ?? []
    const replace = this.tail.length && points.at(-1)?.time === this.tail[0]?.time
    this.view = {
      symbol: this.symbol, quote, state, previousClose: quote?.previous_close ?? this.chart?.previous_close,
      points: this.tail.length ? (replace ? points.slice(0, -1) : points).concat(this.tail) : points,
    }
    for (const listener of this.listeners.keys()) listener(this.view)
  }
}

export async function loadQuotes(day: string, symbols: string[]) {
  const missing = symbols.map(symbol => stockSeries(day, symbol)).filter(entry => {
    const quote = entry.view.quote
    return !entry.loadingQuote && (!quote?.previous_close || !quote.feed?.as_of
      || Date.now() - Date.parse(quote.feed.as_of) > interval)
  })
  if (!missing.length) return
  for (const entry of missing) entry.loadingQuote = true
  try {
    const codes = missing.map(entry => entry.symbol).join(',')
    const quotes = await fetchJson<Quote[]>('/api/stock-quotes?symbols=' + codes)
    if (session === day) for (const quote of quotes) stockSeries(day, quote.symbol).receive(quote)
  } finally {
    for (const entry of missing) entry.loadingQuote = false
  }
}
