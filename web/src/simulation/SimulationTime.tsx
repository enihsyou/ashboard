import { Fragment, useEffect, useRef, useState } from 'react'
import { formatMarketTime } from '../presentation'
import { useWheelStep } from '../ui/use-wheel-step'
import { clockParts, stepTime, timeFromParts } from './control-values'

const wheelDelay = 180

/** 时分秒共用一份草稿，连续滚动结束或离开整组输入后只推进一次。 */
export function SimulationTime({ now, seek, seeking }: { now: number; seek: (at: number) => void; seeking: boolean }) {
  const group = useRef<HTMLSpanElement>(null)
  const [draft, edit] = useState<string[]>()
  const timer = useRef<number>(undefined)
  const parts = draft ?? formatMarketTime(new Date(now).toISOString()).split(':')
  useEffect(() => () => clearTimeout(timer.current), [])

  function commit(at = draft && timeFromParts(now, draft)) {
    clearTimeout(timer.current)
    edit(undefined)
    if (at !== undefined && Math.floor(at / 1000) !== Math.floor(now / 1000)) seek(at)
  }

  function adjust(index: number, up: boolean) {
    const step = clockParts[index]!.step
    const at = stepTime(timeFromParts(now, parts) ?? now, up ? step : -step)
    edit(formatMarketTime(new Date(at).toISOString()).split(':'))
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => commit(at), wheelDelay)
  }

  useWheelStep(seeking ? null : group, (event, up) => {
    if (event.target instanceof HTMLInputElement) adjust(Number(event.target.dataset.part), up)
  })

  function move(index: number) {
    group.current?.querySelectorAll('input')[index]?.focus()
  }

  function change(index: number, text: string) {
    clearTimeout(timer.current)
    if (!/^\d{0,2}$/.test(text) || Number(text) > clockParts[index]!.max) return
    edit(parts.with(index, text))
    if (text.length === 2) move(index + 1)
  }

  function navigate(event: React.KeyboardEvent<HTMLInputElement>, index: number) {
    const { key } = event
    if (key === 'Escape') {
      clearTimeout(timer.current)
      edit(undefined)
    } else if (key === 'Enter') commit()
    else if (key === 'ArrowLeft' || key === 'ArrowRight') move(index + (key === 'ArrowLeft' ? -1 : 1))
    else if (key === 'ArrowUp' || key === 'ArrowDown') adjust(index, key === 'ArrowUp')
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <span
      className='simulation-time'
      ref={group}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) commit()
      }}
    >
      <span aria-hidden='true'>{parts.map(part => part.padStart(2, '0')).join(':')}</span>
      <span className='simulation-edit'>
        {clockParts.map(({ label, max }, index) => (
          <Fragment key={label}>
            {index > 0 && ':'}
            <input
              aria-label={label}
              title={`${label}，滚轮调整或输入后按回车`}
              role='spinbutton'
              aria-valuemin={0}
              aria-valuemax={max}
              aria-valuenow={Number(parts[index])}
              data-part={index}
              inputMode='numeric'
              maxLength={2}
              disabled={seeking}
              value={parts[index]}
              onFocus={event => event.currentTarget.select()}
              onClick={event => event.currentTarget.select()}
              onChange={event => change(index, event.target.value)}
              onKeyDown={event => navigate(event, index)}
            />
          </Fragment>
        ))}
      </span>
    </span>
  )
}
