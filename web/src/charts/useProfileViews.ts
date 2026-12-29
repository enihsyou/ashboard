import { useState } from 'react'
import type { Mode, Trace } from './profile-analysis'

export function useProfileViews(densityInitially = true) {
  const [mode, setMode] = useState<Mode>('volume')
  const [density, setDensity] = useState(densityInitially)
  const [trace, toggleTrace] = useState<Trace>()
  return { mode, change: (next: Mode) => setMode(next), density, toggleDensity: () => setDensity(!density), trace, toggleTrace }
}

export type ProfileViewState = ReturnType<typeof useProfileViews>
