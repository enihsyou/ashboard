import type { MarketPatch, MarketState, PriceDay, SecurityQuote, VolumeCandle } from '../contract'
import { network, type ApiTransport } from '../api-transport.ts'
import type { SimulatedMarket } from './simulated-market'
import { mainlandSession } from '../market/trading-time.ts'

const candleDays = 250 // 模拟日 K 约一个交易年。
const profileMinutes = 5

/** 按日 K 的价格区间和成交量生成分价图，每个时段一笔。 */
function profile({ date, open, high, low, close, volume_lots }: VolumeCandle): PriceDay {
  const cells: PriceDay['cells'] = {}
  const last = mainlandSession.duration / profileMinutes + 1
  const lots = Math.floor(volume_lots / (last + 1))
  for (let slot = 0; slot <= last; slot++) {
    let value = low + ((high - low) * (1 + Math.sin(slot))) / 2
    if (slot === 0) value = open
    if (slot === last) value = close
    const price = Math.round(100 * value)
    const row = (cells[price] ??= {})
    row[slot] = [slot === last ? volume_lots - lots * last : lots]
  }
  return { date, close, state: 'ready', cells }
}

class LocalStream extends EventTarget {
  onmessage: ((event: MessageEvent<string>) => void) | null = null
  onerror = null
  close = () => {}

  send(type: string, payload: unknown) {
    const event = new MessageEvent(type, { data: JSON.stringify(payload) })
    this.dispatchEvent(event)
    if (type === 'message') this.onmessage?.(event)
  }
}

function quotes(market: SimulatedMarket, symbols: string[]) {
  return symbols.map(symbol => market.quote(symbol)).filter((item): item is SecurityQuote => !!item && 'kind' in item)
}

function request(url: string) {
  const { pathname, searchParams: query } = new URL(url, 'http://localhost')
  const symbols = query.get('symbols')?.split(',') ?? []
  return { pathname, query, symbols }
}

/** 模拟行情只对已订阅的标的发报价，图表仍由看板按版本请求。 */
export class MarketTransport implements ApiTransport {
  private readonly market: SimulatedMarket
  private readonly listeners = new Set<(quotesOnly?: boolean) => void>()

  constructor(market: SimulatedMarket) {
    this.market = market
  }

  async fetch(url: string, options?: RequestInit) {
    options?.signal?.throwIfAborted()
    const { pathname, query, symbols } = request(url)
    const market = this.market
    switch (pathname) {
      case '/api/stock-quotes':
        return Response.json(quotes(market, symbols))
      case '/api/series': {
        const day = query.get('date')!
        return Response.json(Object.fromEntries(symbols.map(key => [key, market.series(key, day)])))
      }
      case '/api/breadth/distribution':
        return Response.json(market.distribution())
      case '/api/etf-activity':
        return Response.json(market.etfs())
      case '/api/catalog':
      case '/api/meta':
      case '/api/speech':
        return network.fetch(url, options)
    }
    const symbol = pathname.split('/').at(-1)!
    const profileRequest = pathname.startsWith('/api/price-profile/')
    if (profileRequest || pathname.startsWith('/api/candles/')) {
      const limit = Number(query.get(profileRequest ? 'days' : 'limit') ?? candleDays)
      if (!Number.isInteger(limit) || limit < 1 || limit > candleDays) return new Response(null, { status: 400 })
      const rows = market.candles(symbol, limit)
      return Response.json(profileRequest ? rows.map(profile) : rows)
    }
    if (pathname.startsWith('/api/config/')) return network.fetch(url, options)
    return Response.json({ detail: '模拟市场不提供此接口' }, { status: 404 })
  }

  stream(url: string) {
    const { pathname, symbols } = request(url)
    const stream = new LocalStream()
    const market = this.market
    let previous: MarketState | undefined
    const publish = (quotesOnly = false) => {
      if (pathname === '/api/stock-quotes/events') return stream.send('message', quotes(market, symbols))
      if (pathname === '/api/etf-activity/events') {
        if (!quotesOnly) stream.send('message', market.etfs())
        return
      }
      const state = market.snapshot()
      stream.send('clock', market.now)
      if (!previous) {
        stream.send('calendar', {})
        stream.send('snapshot', state)
      } else {
        const stocks: Record<string, SecurityQuote | null> = { ...state.stocks }
        for (const key of Object.keys(previous.stocks)) if (!stocks[key]) stocks[key] = null
        const { source: _source, trade_date: _day, ...summary } = state
        const { generated_at, phase, quotes, rankings, breadth } = summary
        const patch: MarketPatch = quotesOnly ? { generated_at, phase, quotes, rankings, breadth, stocks } : { ...summary, stocks }
        stream.send('update', patch)
        const wave = market.wave()
        if (wave && wave.at !== previousWave) {
          previousWave = wave.at
          stream.send('wave', wave)
        }
      }
      previous = state
    }
    let previousWave: string | undefined
    if (!['/api/events', '/api/stock-quotes/events', '/api/etf-activity/events'].includes(pathname))
      throw new Error('未知模拟订阅 ' + pathname)
    this.listeners.add(publish)
    stream.close = () => {
      this.listeners.delete(publish)
    }
    queueMicrotask(() => {
      if (!this.listeners.has(publish)) return
      stream.dispatchEvent(new Event('open'))
      publish()
    })
    return stream
  }

  publish(quotesOnly = false) {
    for (const notify of this.listeners) notify(quotesOnly)
  }
}
