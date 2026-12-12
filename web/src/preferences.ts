import type { Rule } from './alert-engine'
import type { Layout, Theme } from './panels/market-header'
import type { WatchStock } from './stock-catalog'

const keys = {
  theme: 'ashboard:theme',
  layout: 'ashboard:layout',
  watchlist: 'ashboard:watchlist',
  alerts: 'ashboard:alerts:v1',
  stockIndicators: 'ashboard:stock-indicators',
}

type AlertSettings = { voice: boolean; speed: number; rules: Rule[] }

const defaultAlerts: AlertSettings = {
  voice: false, speed: 1.25,
  rules: [{ id: 'anomaly-*', kind: 'anomaly', symbol: '*', enabled: true, minutes: 1, threshold: 0 }],
}

export const defaultStockIndicators = { ma: true, bbi: false }

export const preferences = {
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
    read(): AlertSettings {
      try {
        const saved = JSON.parse(localStorage.getItem(keys.alerts) ?? 'null')
        if (Array.isArray(saved?.rules) && typeof saved.voice === 'boolean' &&
          typeof saved.speed === 'number' && saved.speed >= .75 && saved.speed <= 2.5) {
          saved.rules = saved.rules.flatMap((rule: Rule) => rule.kind === 'move'
            ? [{ ...rule, kind: 'rise' }, { ...rule, id: rule.id + '-fall', kind: 'fall' }]
            : [rule])
          return saved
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
