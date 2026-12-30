import { useEffect, useState } from 'react'
import type { SecurityRef } from '../contract'
import { type WatchCategory, loadCatalog, searchStocks, targetChoices, watchResults } from './security-catalog'
import { useResource } from '../use-json'

const debounceMs = 100
const loadStocks = () => loadCatalog('stock')
const loadFunds = () => loadCatalog('etf')

type Source = { targets: SecurityRef[]; category?: 'etf' } | { exclude: SecurityRef[]; category?: WatchCategory; enabled?: boolean }

/** 为证券选择器提供搜索状态。传 targets 优先匹配已有标的，传 exclude 则把已选项与新增候选分开。 */
export function useSecuritySearch(source: Source) {
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const [settled, setSettled] = useState('')
  const local = 'targets' in source
  const enabled = local ? source.category === 'etf' : source.enabled !== false
  const category = source.category ?? (local ? 'stock' : 'all')
  const shares = useResource(enabled && category !== 'etf' ? 'stock' : undefined, loadStocks)
  const funds = useResource(enabled && category !== 'stock' ? 'etf' : undefined, loadFunds)
  const [remote, setRemote] = useState<{ term: string; rows: SecurityRef[] | null }>()
  const excluded = 'exclude' in source ? source.exclude.length : 0

  useEffect(() => {
    if (!enabled || !term) return
    const timer = window.setTimeout(() => setSettled(term), debounceMs)
    return () => window.clearTimeout(timer)
  }, [enabled, term])

  const ready = !enabled || term === settled
  useEffect(() => {
    if (!enabled || !ready || !term || category === 'etf' || shares.data) return
    const controller = new AbortController()
    const { signal } = controller
    void searchStocks(term, excluded, signal)
      .then(rows => {
        if (!signal.aborted) setRemote({ term, rows })
      })
      .catch(() => {
        if (!signal.aborted) setRemote({ term, rows: null })
      })
    return () => controller.abort()
  }, [enabled, ready, term, category, excluded, shares.data])

  const rows = shares.data ?? (remote?.term === term ? remote.rows : undefined)
  const matches =
    'exclude' in source && enabled
      ? watchResults(source.exclude, ready ? (rows ?? []) : [], ready ? (funds.data ?? []) : [], category, term)
      : { selected: [], suggestions: [] }
  const choices = local ? targetChoices(source.targets, term, ready ? (funds.data ?? undefined) : undefined) : matches.suggestions
  const failed = (category !== 'etf' && rows === null) || funds.data === null
  const loaded = !enabled || (ready && (category === 'etf' || !!rows) && (category === 'stock' || !!funds.data))

  return {
    query,
    setQuery,
    choices,
    selected: matches.selected,
    failed,
    empty: !!term && loaded && !choices.length && !matches.selected.length,
    retry() {
      setRemote(undefined)
      if (funds.data === null) funds.retry()
      if (!shares.data) shares.retry()
    },
  }
}
