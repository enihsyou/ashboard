import { useEffect, type ReactNode, type RefObject } from 'react'
import { range } from './price'
import { reportLinks, type Bar, type ReportMark } from './report-links'
import type { AnalysisLevel, AnalysisReport } from '../contract'

export function ReportBody({
  report,
  focus,
  locate,
  days,
  preview,
  chart,
}: {
  report: AnalysisReport
  focus?: AnalysisLevel
  locate: (level: AnalysisLevel) => void
  days?: Bar[]
  preview: (mark?: ReportMark) => void
  chart: RefObject<HTMLDivElement | null>
}) {
  useEffect(() => () => preview(undefined), [days, preview])

  function linked(text: string) {
    if (!days?.length) return text
    const parts: ReactNode[] = []
    let offset = 0
    for (const link of reportLinks(text, days)) {
      parts.push(text.slice(offset, link.start))
      parts.push(
        <button
          key={link.start}
          className='ad-reference'
          aria-label={link.text + '，在日 K 上查看'}
          onPointerEnter={event => {
            if (event.pointerType === 'mouse') preview(link.mark)
          }}
          onPointerLeave={event => {
            if (event.pointerType === 'mouse') preview(undefined)
          }}
          onFocus={event => {
            if (event.currentTarget.matches(':focus-visible')) preview(link.mark)
          }}
          onBlur={() => preview(undefined)}
          onClick={event => {
            event.currentTarget.focus({ preventScroll: true })
            preview(link.mark)
            chart.current?.scrollIntoView({ block: 'nearest' })
          }}
        >
          {link.text}
        </button>,
      )
      offset = link.start + link.text.length
    }
    return [...parts, text.slice(offset)]
  }

  return (
    <>
      <h3>{linked(report.title)}</h3>
      <p>{linked(report.summary)}</p>
      <div className='ad-levels'>
        {report.levels.map(level => (
          <div key={level.id} className='ad-level' data-kind={level.kind}>
            <button aria-pressed={level === focus} onClick={() => locate(level)}>
              <b>{level.kind}</b>
              <strong>{range(level)}</strong>
            </button>
            <span>{linked(level.why)}</span>
          </div>
        ))}
      </div>
      <p className='ad-risk'>{linked(report.invalid)}</p>
    </>
  )
}
