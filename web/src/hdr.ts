import { createContext, useSyncExternalStore } from 'react'
import type { HdrSettings } from './preferences'

export const Hdr = createContext<HdrSettings | null>(null)

const display = matchMedia('(dynamic-range: high) and (forced-colors: none)')
function subscribe(update: () => void) {
  display.addEventListener('change', update)
  return () => display.removeEventListener('change', update)
}

export function useHdrDisplay() {
  return useSyncExternalStore(subscribe, () => display.matches)
}
