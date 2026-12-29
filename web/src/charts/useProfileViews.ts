import { useState } from 'react'
import type { Mode, Trace } from './profile-analysis'

export function useProfileViews(densityInitially = true) {
  const [mode, setMode] = useState<Mode>('volume')
  const [density, setDensity] = useState(densityInitially)
  const [trace, setTrace] = useState<Trace>('average')
  return { mode, change: (next: Mode) => setMode(next), density, toggleDensity: () => setDensity(!density), trace, setTrace }
}

export type ProfileViewState = ReturnType<typeof useProfileViews>
