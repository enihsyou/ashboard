import { anomalyLabels, intradayAnomalyPrefix } from './anomaly-types.ts'
import { normalizeRules, type Rule } from './alert-engine.ts'
import type { Anomaly } from './contract'
import type { Layout, Theme } from './panels/market-header'
import type { WatchStock } from './stock-catalog'

const keys = {
  theme: 'ashboard:theme',
  layout: 'ashboard:layout',
  hiddenAnomalies: 'ashboard:hidden-anomalies',
  intradayAnomalies: 'ashboard:intraday-anomalies',
  watchlist: 'ashboard:watchlist',
  alerts: 'ashboard:alerts:v1',
  stockIndicators: 'ashboard:stock-indicators',
}

type AlertSettings = { voice: boolean; speed: number; rules: Rule[] }
type IntradayAnomalies = { date: string; items: Anomaly[] }

export const intradayAnomalyLimit = 24
const defaultAlerts: AlertSettings = {
  voice: true, speed: 1.2, rules: [],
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
  intradayAnomalies: {
    read(): IntradayAnomalies | undefined {
      try {
        const saved: Partial<IntradayAnomalies> | null =
          JSON.parse(localStorage.getItem(keys.intradayAnomalies) ?? 'null')
        if (typeof saved?.date !== 'string' || !Array.isArray(saved.items)) return
        const items = saved.items.filter(item =>
          typeof item?.id === 'string' && item.id.startsWith(intradayAnomalyPrefix) &&
          typeof item.symbol === 'string' && typeof item.name === 'string' && typeof item.time === 'string' &&
          item.kind === 'stock' && (item.value === null || typeof item.value === 'string') &&
          ((item.direction === 'up' && item.label === '当日新高') ||
            (item.direction === 'down' && item.label === '当日新低'))).slice(0, intradayAnomalyLimit)
        return { date: saved.date, items }
      } catch {
        return undefined
      }
    },
    write(value: IntradayAnomalies) {
      try {
        localStorage.setItem(keys.intradayAnomalies, JSON.stringify(value))
      } catch {
        // Keep the live list available if browser storage fails.
      }
    },
  },
  watchlist: {
    read(): WatchStock[] {
      try {
        const saved: unknown = JSON.parse(localStorage.getItem(keys.watchlist) ?? '[]')
        return Array.isArray(saved) ? saved.filter((item): item is WatchStock =>
          item && typeof item.symbol === 'string' && typeof item.name === 'string').map(({ symbol, name }) => ({ symbol, name })) : []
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
