import { SegmentedControl } from '../ui/SegmentedControl'
import { copy, dialogs } from '../copy'
import { Icon } from '../ui/Icon'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SecurityRef } from '../contract'
import { SettingsDialog } from '../ui/SettingsDialog'
import { loadCatalog, planWatchImport, type WatchImportMode } from '../securities/security-catalog'
import { useResource } from '../use-json'

const loadStocks = () => loadCatalog('stock')
const loadFunds = () => loadCatalog('etf')

const modes: readonly { key: WatchImportMode; title: string }[] = [
  { key: 'append', title: '追加' },
  { key: 'replace', title: '覆盖' },
]

const maxUnknownShown = 8

export function WatchlistImport({
  watchlist,
  onChange,
  onOpen,
}: {
  watchlist: SecurityRef[]
  onChange: (watchlist: SecurityRef[]) => void
  onOpen: () => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type='button'
        className='watchlist-import-trigger'
        aria-haspopup='dialog'
        title={dialogs.watchImport}
        aria-label={dialogs.watchImport}
        onClick={() => {
          onOpen()
          setOpen(true)
        }}
      >
        <Icon size={16}>
          <path d='M3 6h12M3 12h12M3 18h7M18 14v6M15 17h6' />
        </Icon>
      </button>
      {open &&
        createPortal(<WatchlistImportDialog watchlist={watchlist} onChange={onChange} onClose={() => setOpen(false)} />, document.body)}
    </>
  )
}

function WatchlistImportDialog({
  watchlist,
  onChange,
  onClose,
}: {
  watchlist: SecurityRef[]
  onChange: (watchlist: SecurityRef[]) => void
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

  const catalog = useMemo(() => [...(shares.data ?? []), ...(funds.data ?? [])], [shares.data, funds.data])
  const failed = shares.data === null || funds.data === null
  const loading = !failed && (shares.data === undefined || funds.data === undefined)
  const ready = !!shares.data && !!funds.data
  const hasInput = text.trim().length > 0
  const plan = useMemo(
    () => (hasInput && ready ? planWatchImport(text, catalog, watchlist, mode) : undefined),
    [hasInput, ready, text, catalog, watchlist, mode],
  )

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
      status = watchlist.length
        ? `将替换为 ${plan.matched.length} 只（覆盖现有 ${watchlist.length} 只）`
        : `将导入 ${plan.matched.length} 只`
    } else if (!plan.added.length) {
      status = `识别到 ${plan.matched.length} 只，均已在自选中`
    } else {
      status = `将新增 ${plan.added.length} 只` + (plan.existing.length ? `，跳过已关注 ${plan.existing.length} 只` : '')
    }
  }

  const watched = useMemo(() => new Set(watchlist.map(security => security.symbol)), [watchlist])
  const submitLabel =
    !canSubmit || !plan
      ? mode === 'replace'
        ? '确认覆盖'
        : '确认追加'
      : mode === 'replace'
        ? `覆盖为 ${plan.matched.length} 只`
        : `追加 ${plan.added.length} 只`

  function submitShortcut(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      submit()
    }
  }

  return (
    <SettingsDialog
      title={dialogs.watchImport}
      onClose={onClose}
      controls={<SegmentedControl className='alert-scopes' aria-label='导入方式' options={modes} value={mode} onChange={setMode} />}
    >
      <textarea
        className='watchlist-import-text'
        ref={area}
        aria-label='股票或 ETF 代码列表'
        spellCheck={false}
        value={text}
        onChange={event => setText(event.target.value)}
        onKeyDown={submitShortcut}
        placeholder={'粘贴代码列表，每行一只或用空格、逗号分隔，支持“代码 名称”格式\n例如：603319 美湖股份'}
      />
      {plan && plan.matched.length > 0 && (
        <ul className='watchlist-import-preview' aria-label='已识别标的'>
          {plan.matched.map(item => {
            const duplicate = mode === 'append' && watched.has(item.symbol)
            return (
              <li key={item.symbol} data-existing={duplicate || undefined}>
                <span className='security-name-text'>{item.name}</span>
                <small>
                  {item.kind === 'etf' ? 'ETF ' : ''}
                  {item.symbol.slice(2)}
                </small>
                {duplicate && <small>{copy.watched}</small>}
              </li>
            )
          })}
        </ul>
      )}
      {plan && plan.unknown.length > 0 && (
        <p className='watchlist-import-unknown' role='status'>
          未匹配 {plan.unknown.length} 个：{plan.unknown.slice(0, maxUnknownShown).join('、')}
          {plan.unknown.length > maxUnknownShown ? ' 等' : ''}
        </p>
      )}
      <div className='alert-actions watchlist-import-actions'>
        <small role='status' data-error={statusError}>
          {status}
        </small>
        {failed && (
          <button type='button' onClick={retry}>
            {copy.retry}
          </button>
        )}
        <button type='button' onClick={onClose}>
          {copy.cancel}
        </button>
        <button type='button' className='alert-save' disabled={!canSubmit} onClick={submit}>
          {submitLabel}
        </button>
      </div>
    </SettingsDialog>
  )
}
