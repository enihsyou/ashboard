import { validModule } from '../config/config-transfer.ts'
import { createStore, isObject } from '../storage.ts'
import { pipLimit, type PipSettings } from './pip-pages.ts'

export const pipSettings = createStore<PipSettings>({
  key: 'ashboard:watch-pip',
  version: 1,
  fallback: { limit: 4, slots: {} },
  validate: (saved): saved is PipSettings =>
    isObject(saved) &&
    (saved.mode === undefined || saved.mode === 'document' || saved.mode === 'video') &&
    typeof saved.limit === 'number' &&
    Number.isInteger(saved.limit) &&
    saved.limit >= pipLimit.min &&
    saved.limit <= pipLimit.max &&
    (saved.order === undefined || (Array.isArray(saved.order) && saved.order.every(s => typeof s === 'string'))) &&
    (saved.extras === undefined || validModule.watchlist(saved.extras)) &&
    isObject(saved.slots) &&
    Object.values(saved.slots).every(
      slot => slot === 'pin' || slot === 'hide' || (typeof slot === 'number' && Number.isSafeInteger(slot) && slot >= 0),
    ),
})
