import { lazy, Suspense, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AnalysisReportEntry } from '../contract'
import { copy, dialogs } from '../copy'
import { loadCatalog } from '../securities/security-catalog'
import { Icon } from '../ui/Icon'
import { OverlayScrollbar } from '../ui/OverlayScrollbar'
import { SettingsDialog } from '../ui/SettingsDialog'
import { cancelDialog } from '../ui/dialog-close'
import { useJson, useResource } from '../use-json'
import { filterReports, root } from './tasks'

const StockAnalysis = lazy(() => import('./StockAnalysis'))
const pageSize = 50
const stamp = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function stocks() {
  return loadCatalog('stock')
}

function openReport(dialog: HTMLDialogElement | null) {
  if (!dialog) return
  dialog.showModal()
  return () => dialog.close()
}

export function ReportHistory({ onClose }: { onClose: () => void }) {
  const { data, retry } = useJson<AnalysisReportEntry[]>(root + '/reports')
  const catalog = useResource(data?.length ? 'stock' : undefined, stocks)
  const names = useMemo(() => new Map(catalog.data?.map(row => [row.symbol, row.name])), [catalog.data])
  const [query, search] = useState('')
  const [visible, show] = useState(pageSize)
  const [selected, select] = useState<AnalysisReportEntry>()

  function closeReport() {
    select(undefined)
  }

  function list() {
    if (data === undefined) return <p role='status'>{copy.loading}</p>
    if (data === null) return <button onClick={retry}>无法读取研判报告，点击重试</button>
    if (!data.length) return <p>暂无研判报告</p>
    const matches = filterReports(data, names, query)
    return (
      <>
        <div className='report-search'>
          <input
            type='search'
            aria-label='搜索研判报告'
            placeholder='股票名称、代码、分析师或报告标题'
            value={query}
            onChange={event => {
              search(event.target.value)
              show(pageSize)
            }}
          />
          <small role='status'>{matches.length} 份</small>
        </div>
        {catalog.data === null && <button onClick={catalog.retry}>无法读取股票名称，点击重试</button>}
        {!matches.length && <p>没有匹配的研判报告</p>}
        <ol className='report-list' key={query}>
          {matches.slice(0, visible).map(entry => (
            <li key={entry.id}>
              <button aria-haspopup='dialog' onClick={() => select(entry)}>
                <span className='report-heading'>
                  <strong className='security-name-text'>{names.get(entry.request.symbol) ?? entry.request.symbol.toUpperCase()}</strong>
                  {names.has(entry.request.symbol) && <small>{entry.request.symbol.slice(2)}</small>}
                  <time dateTime={entry.created} title='发起时间'>
                    {stamp.format(new Date(entry.created))}
                  </time>
                </span>
                <span>{entry.title}</span>
                <small>
                  截至 {entry.request.as_of} · 未来 {entry.request.horizon} 个交易日 · {entry.analyst}
                </small>
                <Icon size={16}>
                  <path d='m9 5 7 7-7 7' />
                </Icon>
              </button>
            </li>
          ))}
          {visible < matches.length && (
            <li>
              <button onClick={() => show(visible + pageSize)}>{copy.loadMore}</button>
            </li>
          )}
          <OverlayScrollbar list />
        </ol>
      </>
    )
  }

  return (
    <SettingsDialog title={dialogs.reports} onClose={onClose}>
      <div className='report-history'>{list()}</div>
      {selected &&
        createPortal(
          <dialog
            ref={openReport}
            className='security-chart'
            data-expanded='true'
            data-analysis='true'
            aria-label={selected.title}
            onCancel={event => cancelDialog(event, closeReport)}
          >
            <Suspense fallback={<div role='status'>{copy.loading}</div>}>
              <StockAnalysis
                target={{
                  symbol: selected.request.symbol,
                  name: names.get(selected.request.symbol) ?? selected.request.symbol.toUpperCase(),
                  kind: 'stock',
                }}
                reportId={selected.id}
                onClose={closeReport}
              />
            </Suspense>
          </dialog>,
          document.body,
        )}
    </SettingsDialog>
  )
}
