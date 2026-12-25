import { Icon } from '../Icon'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SecurityRef } from '../contract'
import { etfCatalog } from '../etf'
import { SettingsDialog } from '../SettingsDialog'
import { loadCatalog, planWatchImport, type WatchImportMode } from '../stock-catalog'
import { useResource } from '../use-json'

const loadStocks = () => loadCatalog('stock')
const loadFunds = () => loadCatalog('etf')

const modes: readonly { value: WatchImportMode; label: string }[] = [
  { value: 'append', label: '追加' },
  { value: 'replace', label: '覆盖' },
]

const maxUnknownShown = 8

export function WatchlistImport({ stocks, onChange, onOpen }: {
  stocks: SecurityRef[]
  onChange: (stocks: SecurityRef[]) => void
  onOpen: () => void
}) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="watchlist-import-trigger" aria-haspopup="dialog"
      title="批量导入" aria-label="批量导入" onClick={() => {
      onOpen()
      setOpen(true)
    }}>
      <Icon size={16}>
        <path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
      </Icon>
    </button>
    {open && createPortal(<WatchlistImportDialog stocks={stocks} onChange={onChange}
      onClose={() => setOpen(false)} />, document.body)}
  </>
}

function WatchlistImportDialog({ stocks, onChange, onClose }: {
  stocks: SecurityRef[]
  onChange: (stocks: SecurityRef[]) => void
  onClose: () => void
}) {
  const [mode, setMode] = useState<WatchImportMode>('append')
  const [text, setText] = useState('')
  const area = useRef<HTMLTextAreaElement>(null)
  const shares = useResource('stock', loadStocks)
  const funds = useResource('etf', loadFunds)

  useEffect(() => {
    area.current?.focus()
  }, [])

  const etfs = useMemo(() => etfCatalog(funds.data), [funds.data])
  const catalog = useMemo(() => [...(shares.data ?? []), ...etfs], [shares.data, etfs])
  const failed = shares.data === null || funds.data === null
  const loading = !failed && (shares.data === undefined || funds.data === undefined)
  const ready = !!shares.data && !!funds.data
  const hasInput = text.trim().length > 0
  const plan = useMemo(() => (hasInput && ready ? planWatchImport(text, catalog, stocks, mode) : undefined),
    [hasInput, ready, text, catalog, stocks, mode])

  const canSubmit = !!plan && (mode === 'replace' ? plan.matched.length > 0 : plan.added.length > 0)

  function retry() {
    if (shares.data === null) shares.retry()
    if (funds.data === null) funds.retry()
  }

  function submit() {
    if (!canSubmit || !plan) return
    onChange(plan.next)
    onClose()
  }

  let status = ''
  let statusError = false
  if (failed) {
    status = '证券名录加载失败，请重试'
    statusError = true
  } else if (loading) {
    status = '正在加载证券名录…'
  } else if (plan) {
    if (!plan.matched.length) {
      status = plan.unknown.length ? `未匹配到有效标的（${plan.unknown.length} 个代码无效或不支持）` : '未识别到 6 位证券或 ETF 代码'
      statusError = true
    } else if (mode === 'replace') {
      status = stocks.length
        ? `将替换为 ${plan.matched.length} 只（覆盖现有 ${stocks.length} 只）`
        : `将导入 ${plan.matched.length} 只`
    } else if (!plan.added.length) {
      status = `识别到 ${plan.matched.length} 只，均已在自选中`
    } else {
      status = `将新增 ${plan.added.length} 只` + (plan.existing.length ? `，跳过已关注 ${plan.existing.length} 只` : '')
    }
  }

  const watched = useMemo(() => new Set(stocks.map(stock => stock.symbol)), [stocks])
  const submitLabel = !canSubmit || !plan
    ? (mode === 'replace' ? '确认覆盖' : '确认追加')
    : (mode === 'replace' ? `覆盖为 ${plan.matched.length} 只` : `追加 ${plan.added.length} 只`)

  return <SettingsDialog title="批量导入自选" onClose={onClose}
    controls={
      <div className="alert-scopes" role="group" aria-label="导入方式">
        {modes.map(item => <button type="button" key={item.value} aria-pressed={mode === item.value}
          onClick={() => setMode(item.value)}>{item.label}</button>)}
      </div>
    }>
    <textarea className="watchlist-import-text" ref={area} aria-label="股票或 ETF 代码列表" spellCheck={false}
      value={text} onChange={event => setText(event.target.value)}
      onKeyDown={event => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          event.preventDefault()
          submit()
        }
      }}
      placeholder={'粘贴代码列表，每行一只或用空格、逗号分隔，支持“代码 名称”格式\n例如：603319 美湖股份'} />
    {plan && plan.matched.length > 0 && <ul className="watchlist-import-preview" aria-label="已识别标的">
      {plan.matched.map(item => {
        const duplicate = mode === 'append' && watched.has(item.symbol)
        return <li key={item.symbol} data-existing={duplicate || undefined}>
          <span className="stock-name-text">{item.name}</span>
          <small>{item.kind === 'etf' ? 'ETF ' : ''}{item.symbol.slice(2)}</small>
          {duplicate && <small>已关注</small>}
        </li>
      })}
    </ul>}
    {plan && plan.unknown.length > 0 && <p className="watchlist-import-unknown" role="status">
      未匹配 {plan.unknown.length} 个：{plan.unknown.slice(0, maxUnknownShown).join('、')}
      {plan.unknown.length > maxUnknownShown ? ' 等' : ''}
    </p>}
    <div className="alert-actions watchlist-import-actions">
      <small role="status" data-error={statusError}>{status}</small>
      {failed && <button type="button" onClick={retry}>重试</button>}
      <button type="button" onClick={onClose}>取消</button>
      <button type="button" className="alert-save" disabled={!canSubmit} onClick={submit}>{submitLabel}</button>
    </div>
  </SettingsDialog>
}
