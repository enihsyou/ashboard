import { useEffect, useEffectEvent, useState } from 'react'
import { configModules, type Module } from './config-transfer'
import { configEvents } from './config-socket'

const pairingLifetimeMs = 120_000

const params = new URLSearchParams(location.search)
const screenKey = 'ashboard:screen'
const secretKey = 'ashboard:screen-secret'

function secret() {
  const saved = localStorage.getItem(secretKey)
  if (saved) return saved
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const value = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  localStorage.setItem(secretKey, value)
  return value
}

type Settings = { enabled: boolean; name: string; allowed: Module[] }

function readSettings(): Settings {
  const saved = JSON.parse(localStorage.getItem(screenKey) ?? '{}')
  return {
    enabled: params.get('receive') === 'trusted' || !!saved.enabled,
    name: params.get('device')?.trim().slice(0, 32) || saved.name || '客厅电视',
    allowed: saved.allowed ?? configModules,
  }
}

export function useConfigScreen(onReceive: (text: string, allowed: Module[]) => void, onPaired: () => void) {
  const [settings, setSettings] = useState(readSettings)
  const [pairing, setPairing] = useState('')
  const [id, setId] = useState('')
  const [generation, setGeneration] = useState(0)
  const { enabled, name, allowed } = settings
  const receive = useEffectEvent((text: string) => onReceive(text, allowed))
  const paired = useEffectEvent(onPaired)

  useEffect(() => {
    if (!enabled || !name.trim()) return
    let timer: number
    const close = configEvents({ mode: 'trusted', secret: secret(), name: name.trim() }, message => {
      switch (message.event) {
        case 'registered': setId(message.data); break
        case 'pairing':
          setPairing(message.data)
          clearTimeout(timer)
          timer = window.setTimeout(() => setPairing(''), pairingLifetimeMs)
          break
        case 'paired':
          clearTimeout(timer)
          setPairing('')
          paired()
          break
        case 'config': receive(message.data); break
        case 'rejected':
        case 'disconnected':
          clearTimeout(timer)
          setId('')
          setPairing('')
      }
    })
    return () => {
      clearTimeout(timer)
      close()
    }
  }, [enabled, name, generation])

  return {
    ...settings, pairing, id,
    update(change: Partial<Settings>) {
      if ('enabled' in change || 'name' in change) {
        setPairing('')
        setId('')
      }
      const next = { ...settings, ...change }
      setSettings(next)
      localStorage.setItem(screenKey, JSON.stringify(next))
    },
    revoke() {
      localStorage.removeItem(secretKey)
      setId('')
      setPairing('')
      setGeneration(value => value + 1)
    },
  }
}
