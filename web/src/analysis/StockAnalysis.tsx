import { useEffect, useRef, useState } from 'react'
import type { AnalysisInput, AnalysisLevel, AnalysisTask, AnalystList, SecurityRef, VolumeCandle } from '../contract'
import { copy, dialogs } from '../copy'
import { useJson, useResource } from '../use-json'
import { fetchJson } from '../fetch-json'
import { SegmentedControl } from '../ui/SegmentedControl'
import { HistoryIcon } from '../ui/Icon'
import { AnalysisHeader } from './AnalysisHeader'
import { StockChartViews } from '../securities/StockChartViews'
import { Candles, Profile } from './Charts'
import { Analysts } from './Analysts'
import type { ReportMark } from './report-links'
import { ReportBody } from './ReportBody'
import {
  analysisCandles,
  analysisDays,
  analysisFetchCount,
  change,
  horizons,
  initialTask,
  pending,
  preference,
  root,
  stages,
} from './tasks'
import './report.css'

type Props = { target: SecurityRef; reportId?: string; onClose: () => void }
const pollDelay = 3000

async function readAnalysisCandles(symbol: string, signal: AbortSignal) {
  const rows = await fetchJson<VolumeCandle[]>(`/api/candles/${symbol}?limit=${analysisFetchCount}`, signal)
  return analysisCandles(rows)
}

async function readReport(url: string, signal: AbortSignal) {
  return [await fetchJson<AnalysisTask>(url, signal)]
}

export default function StockAnalysis(props: Props) {
  const path = props.reportId ? '/tasks/' + props.reportId : '/tasks?symbol=' + props.target.symbol
  const { data, retry } = useResource<AnalysisTask[]>(root + path, props.reportId ? readReport : fetchJson)
  if (!data)
    return (
      <div role='status'>
        {data === null ? <button onClick={retry}>无法读取分析历史，点击重试</button> : copy.loading}
        <button onClick={props.onClose}>返回</button>
      </div>
    )
  return <Analysis {...props} initial={data} />
}

function Analysis({ target, onClose, initial, reportId }: Props & { initial: AnalysisTask[] }) {
  const [tasks, setTasks] = useState(initial)
  const [selected, select] = useState(initialTask(initial)?.id)
  const [history, showHistory] = useState(false)
  const [settings, configure] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [choice, choose] = useState(preference.read)
  const task = tasks.find(t => t.id === selected)
  const report = task?.report
  const active = task && pending(task) ? task : tasks.find(pending)
  const services = useJson<AnalystList>(!task ? root + '/analysts' : undefined)
  const analysts = services.data?.analysts ?? []
  const analyst = analysts.find(a => a.id === choice.analyst_id) ?? analysts[0]
  const live = useResource(report ? undefined : target.symbol, readAnalysisCandles)
  const snapshot = useJson<AnalysisInput>(report ? root + '/tasks/' + task.id + '/snapshot' : undefined)
  const [view, changeView] = useState<'candles' | 'profile'>('candles')
  const [manual, changeStep] = useState<number>()
  const [overlay, annotate] = useState(true)
  const [focus, highlight] = useState<AnalysisLevel>()
  const [mark, preview] = useState<ReportMark>()
  const [selection, resetSelection] = useState(0)
  const chart = useRef<HTMLDivElement>(null)
  const cutoff = live.data?.at(-1)?.date
  const days = report
    ? snapshot.data?.days
    : live.data?.filter(bar => !task || bar.date <= task.request.as_of).map(bar => ({ ...bar, vol: bar.volume_lots }))
  const levels = overlay && report ? report.levels : []
  const panel = report ? 'report' : task ? 'progress' : 'request'

  useEffect(() => {
    if (!active) return
    const id = active.id
    const controller = new AbortController()
    let timer: number
    async function refresh() {
      if (document.hidden || controller.signal.aborted) return
      window.clearTimeout(timer)
      try {
        const next = await fetchJson<AnalysisTask>(root + '/tasks/' + id, controller.signal)
        setTasks(current => current.map(item => (item.id === next.id && pending(item) ? next : item)))
        setError('')
      } catch {
        if (controller.signal.aborted) return
        setError('暂时无法获取进度，正在重试')
        timer = window.setTimeout(refresh, pollDelay)
      }
    }
    timer = window.setTimeout(refresh, pollDelay)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [active])

  function read(next?: AnalysisTask) {
    if (!next) live.retry()
    select(next?.id)
    showHistory(false)
    highlight(undefined)
    annotate(true)
    changeView('candles')
    setError('')
  }

  async function request(cancel?: AnalysisTask) {
    setBusy(true)
    setError('')
    try {
      let next: AnalysisTask
      if (cancel) {
        next = await change('/tasks/' + cancel.id, 'DELETE')
      } else {
        if (!analyst || !cutoff) return
        const options = { analyst_id: analyst.id, horizon: choice.horizon }
        next = await change('/tasks', 'POST', { symbol: target.symbol, as_of: cutoff, ...options })
        preference.write(options)
      }
      setTasks(current => [next, ...current.filter(t => t.id !== next.id)])
      read(next)
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  function locate(level: AnalysisLevel) {
    chart.current?.scrollIntoView({ block: 'nearest' })
    annotate(true)
    highlight(overlay && focus === level ? undefined : level)
    resetSelection(n => n + 1)
  }

  function graph() {
    if (report && snapshot.data === null) return <button onClick={snapshot.retry}>读取行情快照失败，点击重试</button>
    if (!report && live.data === null) return <button onClick={live.retry}>读取日 K 失败，点击重试</button>
    if (!days?.length) return <p>{days ? '暂无对应行情' : copy.loading}</p>
    const props = { levels, focus: overlay ? focus : undefined, select: highlight }
    if (view === 'profile' && snapshot.data)
      return <Profile key={selection} {...props} days={snapshot.data.days} stepChoice={{ manual, change: changeStep }} />
    return <Candles key={days.at(-1)!.date} {...props} days={days} mark={mark} />
  }

  function form() {
    if (services.data === undefined) return <p>{copy.loading}</p>
    if (services.data === null) return <button onClick={services.retry}>无法读取分析师，点击重试</button>
    if (!services.data.enabled || !analyst)
      return (
        <>
          <p>{services.data.enabled ? '请先添加一位分析师。' : '看板尚未启用外部分析。'}</p>
          <button className='ad-primary' aria-haspopup='dialog' onClick={() => configure(true)}>
            {dialogs.analysts}
          </button>
        </>
      )
    return (
      <form
        onSubmit={event => {
          event.preventDefault()
          void request()
        }}
      >
        {analysts.length === 1 ? (
          <p>{analyst.name}</p>
        ) : (
          <label>
            分析师
            <select value={analyst.id} onChange={e => choose({ ...choice, analyst_id: e.target.value })}>
              {analysts.map(a => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <SegmentedControl
          label='预测周期'
          unit='个交易日'
          options={horizons}
          value={choice.horizon}
          onChange={horizon => choose({ ...choice, horizon })}
        />
        {cutoff && (
          <p>
            截至 {cutoff} 收盘 · 近 {analysisDays} 个交易日
          </p>
        )}
        <button className='ad-primary' disabled={busy || !cutoff}>
          开始分析
        </button>
      </form>
    )
  }

  return (
    <div className='ad-demo analysis'>
      {settings && (
        <Analysts
          onClose={() => {
            configure(false)
            services.retry()
          }}
        />
      )}
      <AnalysisHeader topic='analysis' name={target.name} code={target.symbol.slice(2)} onClose={onClose}>
        {report && (
          <>
            <StockChartViews value={view} onChange={changeView} />
            <button className='ad-toggle' aria-pressed={overlay} onClick={() => annotate(!overlay)}>
              标注
            </button>
          </>
        )}
      </AnalysisHeader>
      <div className='ad-content' data-panel={history ? 'history' : panel}>
        <div className='ad-chart' ref={chart} key={task?.id ?? 'request'}>
          <div className='ad-window'>
            {days?.length ? days[0]!.date + ' – ' + days.at(-1)!.date : ''}
            {report && ' · 报告快照'}
          </div>
          {graph()}
        </div>
        <section className='ad-side'>
          <div className='ad-line'>
            <b>{history ? '分析历史' : { report: '走势分析', request: '发起分析', progress: '分析任务' }[panel]}</b>
            {!reportId && tasks.length > 0 && (
              <button onClick={() => showHistory(!history)}>
                <HistoryIcon />
                {history ? '返回' : '历史 ' + tasks.length}
              </button>
            )}
          </div>
          {history &&
            tasks.map(item => (
              <button key={item.id} className='ad-record' aria-pressed={item.id === selected} onClick={() => read(item)}>
                <small>
                  {item.request.as_of} · {item.analyst} · {item.request.horizon} 日
                </small>
                <strong>{item.report?.title ?? stages[item.state]}</strong>
              </button>
            ))}
          {!history && !task && form()}
          {!history && task && (
            <div aria-live='polite'>
              <small>
                {task.request.as_of} · {task.analyst} · 未来 {task.request.horizon} 个交易日
              </small>
              {report ? (
                <ReportBody
                  report={report}
                  focus={overlay ? focus : undefined}
                  locate={locate}
                  days={view === 'candles' ? snapshot.data?.days : undefined}
                  preview={preview}
                  chart={chart}
                />
              ) : (
                <>
                  <h3>{stages[task.state]}</h3>
                  <p>{task.error}</p>
                </>
              )}
              {!reportId &&
                (pending(task) ? (
                  <>
                    <p>关掉页面后仍可接收报告。取消仅停止看板接收结果。</p>
                    <button disabled={busy} onClick={() => void request(task)}>
                      取消任务
                    </button>
                  </>
                ) : (
                  <button className='ad-primary' onClick={() => read(active)}>
                    {active ? '查看进行中的分析' : '分析最新收盘行情'}
                  </button>
                ))}
            </div>
          )}
          {error && <p role='alert'>{error}</p>}
        </section>
      </div>
    </div>
  )
}
