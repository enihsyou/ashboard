import { copy } from '../copy'
import { useEffect, useEffectEvent, useState } from 'react'

export function ReplayControls({
  times,
  index,
  seek,
  onFrame,
  exit,
}: {
  times: string[]
  index: number
  seek: (index: number) => void
  onFrame: () => void
  exit: () => void
}) {
  const [running, setRunning] = useState(true)
  const [speed, setSpeed] = useState(1)
  const ended = index === times.length - 1
  const playing = running && !ended
  // Scrubbing pauses playback. Resuming on the same frame must not repeat a notice.
  const announce = useEffectEvent(() => {
    if (running) onFrame()
  })
  useEffect(() => {
    announce()
  }, [index])

  useEffect(() => {
    if (!playing) return
    const timer = window.setTimeout(() => seek(index + 1), 1000 / speed)
    return () => window.clearTimeout(timer)
  }, [index, playing, seek, speed])

  return (
    <div className='replay-controls' role='group' aria-label={copy.replay}>
      <button
        type='button'
        aria-label={ended ? '重新播放' : playing ? '暂停回放' : '继续回放'}
        onClick={() => {
          if (ended) seek(0)
          setRunning(!playing)
        }}
      >
        {ended ? '↻' : playing ? 'Ⅱ' : '▶'}
      </button>
      <time>{times[index]}</time>
      <input
        type='range'
        min={0}
        max={times.length - 1}
        value={index}
        aria-label='回放进度'
        aria-valuetext={times[index]}
        onChange={event => {
          setRunning(false)
          seek(event.target.valueAsNumber)
        }}
      />
      <button
        type='button'
        title='每秒回放的交易分钟数'
        aria-label={`每秒 ${speed} 分钟，切换速度`}
        onClick={() => setSpeed(speed === 8 ? 1 : speed * 2)}
      >
        {speed}×
      </button>
      <button type='button' aria-label='退出回放' onClick={exit}>
        退出
      </button>
    </div>
  )
}
