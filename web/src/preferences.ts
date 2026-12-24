import { isBatchRecipe, type BatchRecipe } from './alert-batch.ts'
import { speechSpeed } from './alert-constants.ts'
import { validModule, type Config, type Module } from './config-transfer.ts'
import { createStore } from './storage.ts'

function preference<K extends Module>(key: K, fallback: Config[K], version = 1) {
  return createStore<Config[K]>({ key: 'ashboard:' + key, version, fallback, validate: validModule[key] })
}

export const defaultStockIndicators = { ma: true, bbi: false }

export const preferences = {
  theme: preference('theme', 'system'),
  layout: preference('layout', 'auto'),
  hiddenAnomalies: preference('hiddenAnomalies', []),
  watchlist: preference('watchlist', []),
  rules: preference('rules', [], 2),
  speech: preference('speech', { voice: true, speed: speechSpeed.initial }),
  stockIndicators: preference('stockIndicators', defaultStockIndicators),
  watchTemplate: createStore<BatchRecipe>({
    key: 'ashboard:watchTemplate', version: 1, fallback: {}, validate: isBatchRecipe,
  }),
}
