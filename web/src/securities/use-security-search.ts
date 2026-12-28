import { useEffect, useState } from 'react'
import type { SecurityRef } from '../contract'
import { loadCatalog, searchStocks, targetChoices, watchResults } from './stock-catalog'
import { useResource } from '../use-json'

const debounceMs = 100
const loadStocks = () => loadCatalog('stock')
const loadFunds = () => loadCatalog('etf')

type Source =
  | { targets: SecurityRef[]; category?: 'ETF' }
  | { exclude: SecurityRef[]; category?: '全部' | '证券' | 'ETF'; enabled?: boolean }

export function useSecuritySearch(source: Source) {
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const [settled, setSettled] = useState('')
  const local = 'targets' in source
  const enabled = local ? source.category === 'ETF' : source.enabled !== false
  const category = source.category ?? (local ? '证券' : '全部')
  const shares = useResource(enabled && category !== 'ETF' ? 'stock' : undefined, loadStocks)
  const funds = useResource(enabled && category !== '证券' ? 'etf' : undefined, loadFunds)
  const [remote, setRemote] = useState<{ term: string; rows: SecurityRef[] | null }>()
  const excluded = 'exclude' in source ? source.exclude.length : 0

  useEffect(() => {
    if (!enabled || !term) return
    const timer = window.setTimeout(() => setSettled(term), debounceMs)
    return () => window.clearTimeout(timer)
  }, [enabled, term])

  const ready = !enabled || term === settled
  useEffect(() => {
    if (!enabled || !ready || !term || category === 'ETF' || shares.data) return
    const controller = new AbortController()
    const { signal } = controller
    void searchStocks(term, excluded, signal).then(rows => {
      if (!signal.aborted) setRemote({ term, rows })
    }).catch(() => {
      if (!signal.aborted) setRemote({ term, rows: null })
    })
    return () => controller.abort()
  }, [enabled, ready, term, category, excluded, shares.data])

  const rows = shares.data ?? (remote?.term === term ? remote.rows : undefined)
  const matches = 'exclude' in source && enabled
    ? watchResults(source.exclude, ready ? rows ?? [] : [], ready ? funds.data ?? [] : [], category, term)
    : { selected: [], suggestions: [] }
  const choices = local ? targetChoices(source.targets, term, ready ? funds.data ?? undefined : undefined)
    : matches.suggestions
  const failed = (category !== 'ETF' && rows === null) || funds.data === null
  const loaded = !enabled || (ready && (category === 'ETF' || !!rows) && (category === '证券' || !!funds.data))

  return {
    query, setQuery, choices, selected: matches.selected,
    failed, empty: !!term && loaded && !choices.length && !matches.selected.length,
    retry() {
      setRemote(undefined)
      if (funds.data === null) funds.retry()
      if (!shares.data) shares.retry()
    },
  }
}
