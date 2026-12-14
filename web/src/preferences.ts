import { anomalyLabels } from './anomaly-types.ts'
import { normalizeRules, type Rule } from './alert-engine.ts'
import type { Layout, Theme } from './panels/market-header'
import type { WatchStock } from './stock-catalog'

const keys = {
  hdr: 'ashboard:hdr',
  theme: 'ashboard:theme',
  layout: 'ashboard:layout',
  hiddenAnomalies: 'ashboard:hidden-anomalies',
  watchlist: 'ashboard:watchlist',
  alerts: 'ashboard:alerts:v1',
  stockIndicators: 'ashboard:stock-indicators',
}

type AlertSettings = { voice: boolean; speed: number; rules: Rule[] }

const defaultAlerts: AlertSettings = {
  voice: true, speed: 1.2, rules: [],
}

export const defaultStockIndicators = { ma: true, bbi: false }

const defaultHdr = { enabled: false, gain: 1, price: true, bands: true, names: true }
export type HdrSettings = typeof defaultHdr

export const preferences = {
  hdr: {
    read(): HdrSettings {
      try {
        const saved = JSON.parse(localStorage.getItem(keys.hdr) ?? 'null')
        if (Number.isInteger(saved?.gain) && saved.gain >= 1 && saved.gain <= 8 && typeof saved.enabled === 'boolean' &&
          typeof saved.price === 'boolean' && typeof saved.bands === 'boolean' && typeof saved.names === 'boolean') {
          return saved
        }
      } catch {
        return defaultHdr
      }
      return defaultHdr
    },
    write(value: HdrSettings) {
      localStorage.setItem(keys.hdr, JSON.stringify(value))
    },
  },
  theme: {
    read(): Theme {
      const saved = localStorage.getItem(keys.theme)
      return saved === 'light' || saved === 'dark' ? saved : 'system'
    },
    write(value: Theme) {
      localStorage.setItem(keys.theme, value)
    },
  },
  layout: {
    read(): Layout {
      return localStorage.getItem(keys.layout) === 'tv' ? 'tv' : 'auto'
    },
    write(value: Layout) {
      localStorage.setItem(keys.layout, value)
    },
  },
  hiddenAnomalies: {
    read(): string[] {
      try {
        const saved: unknown = JSON.parse(localStorage.getItem(keys.hiddenAnomalies) ?? '[]')
        return Array.isArray(saved) ? anomalyLabels.filter(label => saved.includes(label)) : []
      } catch {
        return []
      }
    },
    write(value: string[]) {
      localStorage.setItem(keys.hiddenAnomalies, JSON.stringify(value))
    },
  },
  watchlist: {
    read(): WatchStock[] {
      try {
        const saved: unknown = JSON.parse(localStorage.getItem(keys.watchlist) ?? '[]')
        return Array.isArray(saved) ? saved.filter((item): item is WatchStock =>
          item && typeof item.symbol === 'string' && typeof item.name === 'string') : []
      } catch {
        return []
      }
    },
    write(value: WatchStock[]) {
      localStorage.setItem(keys.watchlist, JSON.stringify(value))
    },
  },
  alerts: {
    read(watchlist: WatchStock[]): AlertSettings {
      try {
        const saved = JSON.parse(localStorage.getItem(keys.alerts) ?? 'null')
        if (Array.isArray(saved?.rules) && typeof saved.voice === 'boolean' &&
          typeof saved.speed === 'number' && saved.speed >= .75 && saved.speed <= 2.5) {
          const rules = (saved.rules as Rule[]).flatMap((rule): Rule[] => rule.kind === 'move'
            ? [{ ...rule, kind: 'rise' }, { ...rule, id: rule.id + '-fall', kind: 'fall' }]
            : [rule])
          const previousDefault = rules.find(rule => rule.kind === 'anomaly' && rule.symbol === '*')
          const stockRules = rules.filter(rule => rule !== previousDefault)
          if (previousDefault?.enabled === false) {
            for (const { symbol } of watchlist) {
              if (stockRules.some(rule => rule.kind === 'anomaly' && rule.symbol === symbol)) continue
              stockRules.push({ ...previousDefault, id: 'anomaly-' + symbol, symbol })
            }
          }
          return { voice: saved.voice, speed: saved.speed, rules: normalizeRules(stockRules) }
        }
      } catch {
        return defaultAlerts
      }
      return defaultAlerts
    },
    write(value: AlertSettings) {
      localStorage.setItem(keys.alerts, JSON.stringify(value))
    },
  },
  stockIndicators: {
    read(): typeof defaultStockIndicators {
      try {
        const saved = JSON.parse(localStorage.getItem(keys.stockIndicators) ?? 'null')
        return { ma: saved?.ma !== false, bbi: saved?.bbi === true }
      } catch {
        return defaultStockIndicators
      }
    },
    write(value: typeof defaultStockIndicators) {
      localStorage.setItem(keys.stockIndicators, JSON.stringify(value))
    },
  },
}
