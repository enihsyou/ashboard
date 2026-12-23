import { useEffect, useMemo, useState } from 'react'
import type { EtfRule } from './alert-book'
import type { SecurityRef } from './contract'
import { etfCatalog, etfSuggestions } from './etf'
import { loadCatalog, matchesStock, searchStocks, watchResults } from './stock-catalog'
import { useResource } from './use-json'

const debounceMs = 100
const loadStocks = () => loadCatalog('stock')
const loadFunds = () => loadCatalog('etf')

type Source =
  | { targets: SecurityRef[] }
  | { configured: EtfRule[] }
  | { exclude: SecurityRef[]; category?: '全部' | '证券' | 'ETF'; enabled?: boolean }

export function useSecuritySearch(source: Source) {
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const [settled, setSettled] = useState('')
  const local = 'targets' in source
  const enabled = !local && (!('exclude' in source) || source.enabled !== false)
  const category = 'configured' in source ? 'ETF' : 'exclude' in source ? source.category ?? '全部' : '证券'
  const shares = useResource(enabled && category !== 'ETF' ? 'stock' : undefined, loadStocks)
  const funds = useResource(enabled && category !== '证券' ? 'etf' : undefined, loadFunds)
  const etfs = useMemo(() => etfCatalog(funds.data), [funds.data])
  const [remote, setRemote] = useState<{ term: string; rows: SecurityRef[] | null }>()
  const excluded = 'exclude' in source ? source.exclude.length : 0

  useEffect(() => {
    if (!enabled || !term) return
    const timer = window.setTimeout(() => setSettled(term), debounceMs)
    return () => window.clearTimeout(timer)
  }, [enabled, term])

  const ready = local || term === settled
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
    ? watchResults(source.exclude, ready ? rows ?? [] : [], ready ? etfs : [], category, term)
    : { selected: [], suggestions: [] }
  const volume = 'configured' in source && etfSuggestions(ready ? etfs : [], source.configured, term)
  const choices = local ? source.targets.filter(item => matchesStock(item, term))
    : volume ? volume.choices : matches.suggestions
  const failed = (category !== 'ETF' && rows === null) || funds.data === null
  const loaded = local || (ready && (category === 'ETF' || !!rows) && (category === '证券' || !!funds.data))

  return {
    query, setQuery, choices, selected: matches.selected,
    existing: volume && volume.existing, failed, empty: !!term && loaded && !choices.length && !matches.selected.length,
    retry() {
      setRemote(undefined)
      if (funds.data === null) funds.retry()
      if (!shares.data) shares.retry()
    },
  }
}
