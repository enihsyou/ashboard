import { chartTitles } from '../copy'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChartHelp } from '../charts/ChartHelp'
import { HelpIcon, HistoryIcon, Icon } from '../ui/Icon'
import { formatDelta, formatPrice } from '../presentation'
import { range } from './price'
import { Candles, Profile } from './Charts'
import { latest, prior, sampleReport, snapshot, type Level, type Report } from './sample'
import './demo.css'

const steps = ['等待 Webhook 接收', '已领取任务，正在分析', '正在回传报告']
const stepDuration = 1300
const example = 'https://example.invalid/hooks/ashboard'
type Panel = 'report' | 'request' | 'history' | 'progress'

function Spark() {
  return (
    <Icon size={16}>
      <path d='M10 3c0 6-3 9-8 9 5 0 8 3 8 9 0-6 3-9 8-9-5 0-8-3-8-9ZM19 2v6m-3-3h6' />
    </Icon>
  )
}

export default function AnalysisDemo({ onClose }: { onClose?: () => void }) {
  const chart = useRef<HTMLDivElement>(null)
  const [help, setHelp] = useState(false)
  const [open, setOpen] = useState(true)
  const [reports, setReports] = useState([latest, prior])
  const [report, show] = useState(latest)
  const [panel, setPanel] = useState<Panel>('report')
  const [profile, setProfile] = useState(false)
  const [manual, changeStep] = useState<number>()
  const [overlay, annotate] = useState(true)
  const [focus, highlight] = useState<Level>()
  const [selection, resetSelection] = useState(0)
  const [service, setService] = useState(latest.service)
  const [address, setAddress] = useState(example)
  const [horizon, setHorizon] = useState(5)
  const [step, setStep] = useState<number>()
  const running = step !== undefined
  const days = useMemo(() => snapshot(report.date), [report.date])
  const end = days.at(-1)!
  const change = (end.close / days.at(-2)!.close - 1) * 100
  const Chart = profile ? Profile : Candles

  function read(next: Report) {
    show(next)
    setPanel('report')
    highlight(undefined)
    annotate(true)
    resetSelection(n => n + 1)
  }

  useEffect(() => {
    if (step === undefined) return
    const timer = window.setTimeout(() => {
      if (step < steps.length - 1) {
        setStep(step + 1)
        return
      }
      const result = sampleReport(service.trim(), horizon)
      setReports(history => [result, ...history])
      setStep(undefined)
      read(result)
    }, stepDuration)
    return () => clearTimeout(timer)
  }, [step, service, horizon])

  function revealChart() {
    chart.current?.scrollIntoView({ block: 'nearest' })
  }

  function locate(level: Level) {
    revealChart()
    annotate(true)
    highlight(overlay && focus === level ? undefined : level)
    resetSelection(n => n + 1)
  }

  if (!open)
    return (
      <div className='ad-demo'>
        <div className='ad-line'>
          <b>我的自选</b>
          <small>演示 · 12 月 25 日收盘</small>
        </div>
        <button className='ad-watch' onClick={() => setOpen(true)}>
          <b>中国联通</b> 600050 <strong>4.23</strong> <span className='negative'>−0.24%</span>
          <span>{running ? steps[step] : '查看分析 ›'}</span>
        </button>
      </div>
    )

  return (
    <div className='ad-demo'>
      {help && <ChartHelp topic='demo' onClose={() => setHelp(false)} />}
      <div className='ad-line ad-head'>
        <strong>中国联通</strong>
        <small>600050</small>
        <b className={change < 0 ? 'negative' : 'positive'}>
          {formatPrice(end.close)}　{formatDelta(change, '%')}
        </b>
        <span className='ad-tag'>演示</span>
        <div className='ad-toolbar'>
          <div className='ad-tabs'>
            <button aria-pressed={!profile} onClick={() => setProfile(false)}>
              {chartTitles.candles}
            </button>
            <button aria-pressed={profile} onClick={() => setProfile(true)}>
              {chartTitles.profile}
            </button>
          </div>
          <button className='ad-toggle' aria-pressed={overlay} onClick={() => annotate(!overlay)}>
            <Icon size={15}>
              <path d='M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z' />
              <circle cx='12' cy='12' r='3' />
              {!overlay && <path d='M3 3l18 18' />}
            </Icon>
            标注
          </button>
          <button
            className='ad-primary'
            onClick={() => {
              if (report.date !== latest.date) read(reports[0]!)
              setPanel(running ? 'progress' : 'request')
            }}
          >
            <Spark />
            {running ? '分析中' : '发起分析'}
          </button>
        </div>
        <button aria-label='演示帮助' aria-haspopup='dialog' onClick={() => setHelp(true)}>
          <HelpIcon />
        </button>
        <button aria-label='关闭演示' onClick={onClose ?? (() => setOpen(false))}>
          <Icon size={16}>
            <path d='m5 5 14 14M19 5 5 19' />
          </Icon>
        </button>
      </div>
      <div className='ad-content' data-panel={panel}>
        <div className='ad-chart' ref={chart}>
          {report.date !== latest.date && (
            <div className='ad-window'>
              <span>
                {days[0]!.date.slice(5)} – {report.date}
              </span>
              <button onClick={() => read(reports[0]!)}>回到最新</button>
            </div>
          )}
          <Chart
            key={report.date + '/' + selection}
            days={days}
            stepChoice={{ manual, change: changeStep }}
            levels={overlay ? report.levels : []}
            focus={overlay ? focus : undefined}
            select={highlight}
          />
        </div>
        <section className='ad-side'>
          <div className='ad-line'>
            <b>
              <Spark />
              {{ report: '走势分析', request: '发起分析', progress: '任务进度', history: '历史报告' }[panel]}
            </b>
            {panel === 'report' ? (
              <button onClick={() => setPanel('history')}>
                <HistoryIcon />
                历史 {reports.length}
              </button>
            ) : (
              <button onClick={() => setPanel('report')}>返回</button>
            )}
          </div>
          {panel === 'request' && (
            <form
              onSubmit={event => {
                event.preventDefault()
                if (!service.trim() || !address.trim()) return
                setStep(0)
                setPanel('progress')
              }}
            >
              <label>
                服务名称
                <input value={service} required maxLength={24} onChange={e => setService(e.target.value)} />
              </label>
              <label>
                Webhook 地址
                <input
                  type='url'
                  value={address}
                  onChange={e => setAddress(e.target.value)}
                  spellCheck={false}
                  autoComplete='off'
                  required
                  placeholder={example}
                />
              </label>
              <div className='ad-line'>
                分析周期
                <div className='ad-tabs'>
                  {[1, 5, 10].map(n => (
                    <button key={n} type='button' aria-pressed={horizon === n} onClick={() => setHorizon(n)}>
                      {n} 日
                    </button>
                  ))}
                </div>
              </div>
              <button className='ad-primary' disabled={!service.trim() || !address.trim()}>
                模拟发送
              </button>
            </form>
          )}
          {panel === 'progress' && running && (
            <div className='ad-progress' aria-live='polite'>
              <small>
                {service} · 未来 {horizon} 个交易日
              </small>
              {steps.map((name, i) => (
                <div key={name} data-step={step === i ? 'now' : step > i ? 'done' : 'later'}>
                  <i>{step > i ? '✓' : i + 1}</i>
                  {name}
                </div>
              ))}
              <button
                onClick={() => {
                  setStep(undefined)
                  setPanel('request')
                }}
              >
                取消任务
              </button>
            </div>
          )}
          {panel === 'history' &&
            reports.map((item, i) => (
              <button
                className='ad-record'
                key={i}
                aria-pressed={item === report}
                onClick={() => {
                  read(item)
                  revealChart()
                }}
              >
                <small>
                  {item.date} · {item.service} · {item.horizon} 日
                </small>
                <strong>{item.title}</strong>
              </button>
            ))}
          {panel === 'report' && (
            <div aria-live='polite'>
              <small>
                {report.date} · {report.service} · 未来 {report.horizon} 个交易日
              </small>
              <h3>{report.title}</h3>
              <p>{report.summary}</p>
              <div className='ad-levels'>
                {report.levels.map(level => (
                  <button key={level.kind} data-kind={level.kind} aria-pressed={overlay && level === focus} onClick={() => locate(level)}>
                    <b>{level.kind}</b>
                    <strong>{range(level)}</strong>
                    <span>{level.why}</span>
                  </button>
                ))}
              </div>
              <p className='ad-risk'>{report.invalid}</p>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
