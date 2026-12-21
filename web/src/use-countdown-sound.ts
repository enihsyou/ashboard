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
      const output = context.getOutputTimestamp?.()
      const deadlineTime = output?.performanceTime && output.contextTime !== undefined
        ? output.contextTime + (clock.received + (deadline - clock.server) - output.performanceTime) / 1000
        : context.currentTime + (deadline - marketNow()) / 1000
      for (let secondsBefore = 2; secondsBefore >= 0; secondsBefore--) {
        const last = secondsBefore === 0
        const end = deadlineTime - secondsBefore
        const duration = last ? (color === 'open' ? 0.3 : 0.45) : 0.12
        const start = end - duration
        if (start < context.currentTime) continue
        const oscillator = context.createOscillator()
        const gain = context.createGain()
        oscillator.frequency.value = color === 'open' ? (last ? 880 : 660) : (last ? 659 : 523)
        gain.gain.setValueAtTime(0, start)
        gain.gain.linearRampToValueAtTime(0.12, start + 0.01)
        gain.gain.setValueAtTime(0.12, end - (color === 'open' ? 0.02 : 0.04))
        gain.gain.linearRampToValueAtTime(0, end)
        oscillator.connect(gain).connect(context.destination)
        oscillator.start(start)
        oscillator.stop(end)
        tones.push(oscillator)
      }
    }, Math.max(0, deadline - 3000 - marketNow()))
    return () => {
      clearTimeout(timer)
      for (const tone of tones) tone.stop()
    }
  }, [deadline, color, clock])
}
