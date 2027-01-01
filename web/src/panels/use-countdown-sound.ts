import { clockSample, marketNow } from '../market/market-time.ts'
import { simulationMode } from '../simulation/mode.ts'
import { useEffect, useRef } from 'react'

/** 按音频上下文的秒数安排三声提示，让最后一声恰好在截止时刻结束。 */
export function countdownTones(deadlineTime: number, color: 'open' | 'close') {
  const lastDuration = color === 'open' ? 0.3 : 0.45
  const lastStart = deadlineTime - lastDuration
  const fadeOut = color === 'open' ? 0.02 : 0.04
  return [2, 1, 0].map(beat => {
    const last = beat === 0
    const start = lastStart - beat
    const duration = last ? lastDuration : 0.12
    return {
      start,
      end: start + duration,
      frequency: color === 'open' ? (last ? 880 : 660) : last ? 659 : 523,
      fadeOut,
    }
  })
}

/** 实盘按市场时钟的毫秒时间戳安排倒计时提示，需先完成校时并由用户点击解锁音频。 */
export function useCountdownSound(deadline: number | undefined, color: 'open' | 'close' | undefined) {
  const synced = clockSample() !== undefined
  const audio = useRef<AudioContext | null>(null)

  useEffect(() => {
    if (simulationMode) return
    function unlock() {
      const context = (audio.current ??= new AudioContext())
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
    if (simulationMode || deadline === undefined || !color || !synced) return
    const tones: OscillatorNode[] = []
    const timer = window.setTimeout(
      () => {
        const clock = clockSample()
        const context = (audio.current ??= new AudioContext())
        if (!clock || context.state !== 'running') return
        const output = context.getOutputTimestamp?.()
        const deadlineTime =
          output?.performanceTime && output.contextTime !== undefined
            ? output.contextTime + (clock.received + (deadline - clock.server) - output.performanceTime) / 1000
            : context.currentTime + (deadline - marketNow()) / 1000
        for (const tone of countdownTones(deadlineTime, color)) {
          if (tone.start < context.currentTime) continue
          const oscillator = context.createOscillator()
          const gain = context.createGain()
          oscillator.frequency.value = tone.frequency
          gain.gain.setValueAtTime(0, tone.start)
          gain.gain.linearRampToValueAtTime(0.12, tone.start + 0.01)
          gain.gain.setValueAtTime(0.12, tone.end - tone.fadeOut)
          gain.gain.linearRampToValueAtTime(0, tone.end)
          oscillator.connect(gain).connect(context.destination)
          oscillator.start(tone.start)
          oscillator.stop(tone.end)
          tones.push(oscillator)
        }
      },
      Math.max(0, deadline - 3000 - marketNow()),
    )
    return () => {
      clearTimeout(timer)
      if (marketNow() < deadline) for (const tone of tones) tone.stop()
    }
  }, [deadline, color, synced])
}
