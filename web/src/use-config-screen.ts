import { useEffect, useEffectEvent, useState } from 'react'
import { configModules, type Module } from './config-transfer'
import { fetchApi, openApiStream } from './diagnostics'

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

export function configEvents(mode: 'temporary' | 'trusted', receive: (text: string) => void) {
  const stream = openApiStream('/api/config/events?mode=' + mode, 'code', 'expired', 'challenge', 'pairing', 'paired', 'config')
  stream.addEventListener('config', event => {
    if (mode === 'temporary') stream.close()
    receive(JSON.parse(event.data))
  })
  return stream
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
    const stream = configEvents('trusted', text => receive(text))
    let timer: number
    stream.addEventListener('challenge', async event => {
      try {
        const response = await fetchApi('/api/config/screens/register', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ challenge: event.data, secret: secret(), name: name.trim() }),
        })
        if (response.ok) {
          const key = await response.json()
          if (stream.readyState === EventSource.OPEN) setId(key)
        }
      } catch {
        setId('')
      }
    })
    stream.addEventListener('pairing', event => {
      setPairing(JSON.parse(event.data))
      clearTimeout(timer)
      timer = window.setTimeout(() => setPairing(''), 120_000)
    })
    stream.addEventListener('paired', () => {
      setPairing('')
      paired()
    })
    stream.onerror = () => { setId(''); setPairing('') }
    return () => {
      clearTimeout(timer)
      stream.close()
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
