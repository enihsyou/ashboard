import { Fragment, useEffect, useRef, useState } from 'react'
import { formatMarketTime } from '../presentation'
import { useWheelStep } from '../ui/use-wheel-step'
import { clockParts, stepTime, timeFromParts } from './control-values'
import type { SimulationController } from './controller'

const wheelDelay = 180

/** 时分秒共用一份草稿，连续滚动结束或离开整组输入后只推进一次。 */
export function SimulationTime({ simulation }: { simulation: SimulationController }) {
  const group = useRef<HTMLSpanElement>(null)
  const [draft, edit] = useState<string[]>()
  const timer = useRef<number>(undefined)
  const parts = draft ?? formatMarketTime(new Date(simulation.displayTime).toISOString()).split(':')
  useEffect(
    () => () => {
      clearTimeout(timer.current)
      simulation.editTime(false)
    },
    [simulation],
  )

  function finish(at?: number) {
    clearTimeout(timer.current)
    edit(undefined)
    if (at !== undefined) void simulation.seek(at)
    simulation.editTime(false)
  }

  function commit() {
    if (draft) finish(timeFromParts(simulation.now, draft))
  }

  function adjust(index: number, up: boolean) {
    const step = clockParts[index]!.step
    const current = timeFromParts(simulation.now, parts) ?? simulation.displayTime
    const at = stepTime(simulation.now, current, up ? step : -step)
    if (at === current) return
    simulation.editTime(true)
    edit(formatMarketTime(new Date(at).toISOString()).split(':'))
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => finish(at), wheelDelay)
  }

  useWheelStep(group, (event, up) => {
    if (event.target instanceof HTMLInputElement) adjust(Number(event.target.dataset.part), up)
  })

  function move(index: number) {
    group.current?.querySelectorAll('input')[index]?.focus()
  }

  function change(index: number, text: string) {
    if (!/^\d{0,2}$/.test(text) || Number(text) > clockParts[index]!.max) return
    clearTimeout(timer.current)
    simulation.editTime(true)
    edit(parts.with(index, text))
    if (text.length === 2) move(index + 1)
  }

  function navigate(event: React.KeyboardEvent<HTMLInputElement>, index: number) {
    const { key } = event
    if (key === 'Escape') finish()
    else if (key === 'Enter') commit()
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
              title={`${label}，向上滚动快进或输入更晚的时间后按回车`}
              role='spinbutton'
              aria-valuemin={0}
              aria-valuemax={max}
              aria-valuenow={Number(parts[index])}
              data-part={index}
              inputMode='numeric'
              maxLength={2}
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
