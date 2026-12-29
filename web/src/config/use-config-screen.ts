import { useEffect, useEffectEvent, useState } from 'react'
import { configModules, type Module } from './config-transfer'
import { configEvents, credentialStore } from './config-socket'
import { createStore, isObject } from '../storage'

const pairingLifetimeMs = 120_000

const params = new URLSearchParams(location.search)
const nameLimit = 32
const screenSecret = credentialStore('ashboard:screen-secret')

function secret() {
  const saved = screenSecret.read()
  if (saved) return saved
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const value = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  screenSecret.write(value)
  return value
}

type Settings = { enabled: boolean; name: string; allowed: Module[] }

const screenSettings = createStore<Settings>({
  key: 'ashboard:screen',
  version: 1,
  fallback: { enabled: false, name: '客厅电视', allowed: configModules },
  validate: (value): value is Settings =>
    isObject(value) &&
    typeof value.enabled === 'boolean' &&
    typeof value.name === 'string' &&
    value.name.length <= nameLimit &&
    Array.isArray(value.allowed) &&
    value.allowed.every(key => configModules.includes(key)) &&
    new Set(value.allowed).size === value.allowed.length,
})

function readSettings(): Settings {
  const saved = screenSettings.read()
  return {
    enabled: params.get('receive') === 'trusted' || saved.enabled,
    name: params.get('device')?.trim().slice(0, nameLimit) || saved.name,
    allowed: saved.allowed,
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
        case 'registered':
          setId(message.data)
          break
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
        case 'config':
          receive(message.data)
          break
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
    ...settings,
    pairing,
    id,
    update(change: Partial<Settings>) {
      if ('enabled' in change || 'name' in change) {
        setPairing('')
        setId('')
      }
      const next = { ...settings, ...change }
      setSettings(next)
      screenSettings.write(next)
    },
    revoke() {
      screenSecret.remove()
      setId('')
      setPairing('')
      setGeneration(value => value + 1)
    },
  }
}
