import { clockSample, marketNow } from './market-time.ts'
import { useEffect, useRef } from 'react'

export function useCountdownSound(deadline: number | undefined, color: 'open' | 'close' | undefined) {
  const clock = clockSample()
  const audio = useRef<AudioContext | null>(null)

  useEffect(() => {
    function unlock() {
      const context = audio.current ??= new AudioContext()
      if (context.state === 'suspended') void context.resume().catch(() => {})
    }
    document.addEventListener('click', unlock, true)
    return () => {
      document.removeEventListener('click', unlock, true)
      if (audio.current) void audio.current.close()
      audio.current = null
    }
  }, [])

  useEffect(() => {
    if (deadline === undefined || !clock) return
    const tones: OscillatorNode[] = []
    const timer = window.setTimeout(() => {
      const context = audio.current ??= new AudioContext()
      if (context.state !== 'running') return
      for (let second = 3; second >= 1; second--) {
        const delay = (deadline - second * 1000 - marketNow()) / 1000
        if (delay < -0.1) continue
        const start = context.currentTime + Math.max(0, delay)
        const duration = second === 1 ? (color === 'open' ? 0.3 : 0.45) : 0.12
        const oscillator = context.createOscillator()
        const gain = context.createGain()
        oscillator.frequency.value = color === 'open' ? (second === 1 ? 880 : 660) : (second === 1 ? 659 : 523)
        gain.gain.setValueAtTime(0, start)
        gain.gain.linearRampToValueAtTime(0.12, start + 0.01)
        gain.gain.setValueAtTime(0.12, start + duration - (color === 'open' ? 0.02 : 0.04))
        gain.gain.linearRampToValueAtTime(0, start + duration)
        oscillator.connect(gain).connect(context.destination)
        oscillator.start(start)
        oscillator.stop(start + duration)
        tones.push(oscillator)
      }
    }, Math.max(0, deadline - 3000 - marketNow()))
    return () => {
      clearTimeout(timer)
      for (const tone of tones) tone.stop()
    }
  }, [deadline, color, clock])
}
