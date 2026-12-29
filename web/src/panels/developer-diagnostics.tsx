import { useEffect, useRef, useState } from 'react'
import { ConfirmButton } from '../ui/ConfirmButton'
import { diagnosticReport, getTelemetry, resetTelemetry, type Telemetry } from '../telemetry'

const refreshMs = 1000

function MetricsTable({ columns, rows, detail }: Telemetry['tables'][number]) {
  return (
    <table>
      <thead title={detail}>
        <tr>
          {columns.map(title => (
            <th key={title} scope='col'>
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, ...cells]) => (
          <tr key={name}>
            <th scope='row'>{name}</th>
            {cells.map((value, i) => (
              <td key={columns[i + 1]} className={String(value).includes('.') ? 'decimal' : undefined}>
                {value}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function DeveloperDiagnostics() {
  const [open, setOpen] = useState(false)
  return (
    <details className='developer-metrics' onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>运行统计与诊断</summary>
      {open && <Metrics />}
    </details>
  )
}

function Metrics() {
  const [stats, setStats] = useState(getTelemetry)
  const fallback = useRef<HTMLTextAreaElement>(null)
  const [message, setMessage] = useState('')
  useEffect(() => {
    const timer = window.setInterval(() => setStats(getTelemetry()), refreshMs)
    return () => window.clearInterval(timer)
  }, [])

  async function copyReport() {
    const report = diagnosticReport()
    const area = fallback.current!
    area.hidden = true
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(report)
      else {
        // Local HTTP dashboards may only have synchronous clipboard access.
        area.value = report
        area.hidden = false
        area.select()
        if (!document.execCommand('copy')) throw new Error()
        area.hidden = true
      }
      setMessage('诊断报告已复制')
    } catch {
      area.value = report
      area.hidden = false
      area.select()
      setMessage('请复制已选中的报告')
    }
  }

  function clearStats() {
    resetTelemetry()
    setStats(getTelemetry())
    setMessage('')
    fallback.current!.hidden = true
  }

  return (
    <>
      <div className='developer-action'>
        <button type='button' onClick={copyReport}>
          复制诊断
        </button>
        <ConfirmButton className='developer-clear' question='清空累计运行统计？' confirm='清空' onConfirm={clearStats}>
          清空统计
        </ConfirmButton>
      </div>
      {message && <p role='status'>{message}</p>}
      <textarea ref={fallback} hidden readOnly aria-label='诊断报告' />
      {stats.summary.map(line => (
        <p key={line} className={line.includes('.') ? 'decimal' : undefined}>
          {line}
        </p>
      ))}
      {stats.tables.map(table => (
        <MetricsTable key={table.columns[0]} {...table} />
      ))}
    </>
  )
}
