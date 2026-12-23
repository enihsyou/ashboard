import { validModule, type Config, type Module } from './config-transfer.ts'
import { createStore } from './storage.ts'

function preference<K extends Module>(key: K, fallback: Config[K]) {
  return createStore<Config[K]>({ key: 'ashboard:' + key, version: 1, fallback, validate: validModule[key] })
}

export const defaultStockIndicators = { ma: true, bbi: false }

export const preferences = {
  theme: preference('theme', 'system'),
  layout: preference('layout', 'auto'),
  hiddenAnomalies: preference('hiddenAnomalies', []),
  watchlist: preference('watchlist', []),
  rules: preference('rules', []),
  speech: preference('speech', { voice: true, speed: 1.2 }),
  stockIndicators: preference('stockIndicators', defaultStockIndicators),
}
