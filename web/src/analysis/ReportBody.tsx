import { range } from './price'
import type { AnalysisLevel, AnalysisReport } from '../contract'

export function ReportBody({
  report,
  focus,
  locate,
}: {
  report: AnalysisReport
  focus?: AnalysisLevel
  locate: (level: AnalysisLevel) => void
}) {
  return (
    <>
      <h3>{report.title}</h3>
      <p>{report.summary}</p>
      <div className='ad-levels'>
        {report.levels.map(level => (
          <button key={level.id} data-kind={level.kind} aria-pressed={level === focus} onClick={() => locate(level)}>
            <b>{level.kind}</b>
            <strong>{range(level)}</strong>
            <span>{level.why}</span>
          </button>
        ))}
      </div>
      <p className='ad-risk'>{report.invalid}</p>
    </>
  )
}
