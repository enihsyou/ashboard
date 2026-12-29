import { copy, panels } from '../copy'
import { SecurityName } from '../securities/SecurityChart'
import { memo, useId, useState } from 'react'
import { useSecurityView } from '../securities/use-security-view'
import { StockSparkline } from './stock-sparkline'
import type { SecurityRef, LoadState, Rank, Rankings } from '../contract'
import { feedLabel } from '../market/data-status'
import { formatDelta, tone } from '../presentation'
import { QuoteDetails } from './quote-details'
import { MarketLabel } from './market-label'
import { Empty, OpeningEmpty, Panel } from './shared'

const groupSize = 5
const rankTitles = {
  rising: `${copy.riseSpeed}前${groupSize}`,
  falling: `${copy.fallSpeed}前${groupSize}`,
}

function RankRow({
  quote,
  day,
  live,
  active,
  onFocus,
  rank,
  watched,
}: {
  live: boolean
  day?: string | null
  active: boolean
  onFocus: () => void
  quote: Rank
  rank: number
  watched: boolean
}) {
  const detailsId = useId()
  const view = useSecurityView(day, quote.symbol)
  const current = view?.quote
  const [initial, setInitial] = useState(quote.symbol)
  if (initial && initial !== quote.symbol) setInitial('')
  return (
    <li className='rank-row' tabIndex={active ? 0 : -1} onFocus={onFocus} aria-describedby={detailsId}>
      <span key={quote.symbol} className='neutral' data-replaced={!initial} aria-hidden='true'>
        {rank}
      </span>
      <SecurityName
        kind='stock'
        tabIndex={-1}
        symbol={quote.symbol}
        name={quote.name}
        className={`rank-name${watched ? ' watched-name' : ''}`}
      />
      <StockSparkline
        source='rankings'
        key={day + quote.symbol}
        className='rank-chart'
        tradeDate={day}
        live={live}
        symbol={quote.symbol}
        name={quote.name}
      />
      <strong className={`rank-speed ${tone(quote.speed_pct)}`}>{formatDelta(quote.speed_pct, '%')}</strong>
      <span className={`rank-change ${tone(current?.change_pct)}`}>{formatDelta(current?.change_pct, '%')}</span>
      <QuoteDetails id={detailsId} className='rank-detail' quote={current} />
    </li>
  )
}

function RankGroup({
  title,
  day,
  live,
  offset,
  active,
  onFocus,
  direction,
  rows,
  state,
  watchlist,
}: {
  live: boolean
  day?: string | null
  offset: number
  active: number
  onFocus: (index: number) => void
  title: string
  direction: 'positive' | 'negative'
  rows?: Rank[]
  state?: LoadState
  watchlist: SecurityRef[]
}) {
  const reversed = direction === 'negative'
  const displayed = rows?.slice(0, groupSize) ?? []
  if (reversed) displayed.reverse()

  return (
    <section className='rank-group' aria-label={title}>
      {displayed.length ? (
        <ol className='rank-list' role='list'>
          {displayed.map((quote, index) => (
            <RankRow
              day={day}
              live={live}
              key={index}
              quote={quote}
              active={active === offset + index}
              onFocus={() => onFocus(offset + index)}
              rank={reversed ? displayed.length - index : index + 1}
              watched={watchlist.some(item => item.symbol === quote.symbol)}
            />
          ))}
        </ol>
      ) : (
        <Empty state={state} />
      )}
    </section>
  )
}

export const RankingsPanel = memo(function RankingsPanel({
  data,
  watchlist,
  day,
  live,
}: {
  live: boolean
  day?: string | null
  data?: Rankings
  watchlist: SecurityRef[]
}) {
  const [position, setPosition] = useState(0)
  const rising = Math.min(groupSize, data?.rising.length ?? 0)
  const count = rising + Math.min(groupSize, data?.falling.length ?? 0)
  const hasRows = count > 0
  const active = Math.min(position, count - 1)
  const groups = (
    <>
      <RankGroup
        offset={0}
        active={active}
        onFocus={setPosition}
        day={day}
        live={live}
        title={rankTitles.rising}
        direction='positive'
        rows={data?.rising}
        state={data?.rising_state}
        watchlist={watchlist}
      />
      <RankGroup
        offset={rising}
        active={active}
        onFocus={setPosition}
        day={day}
        live={live}
        title={rankTitles.falling}
        direction='negative'
        rows={data?.falling}
        state={data?.falling_state}
        watchlist={watchlist}
      />
    </>
  )
  return (
    <Panel
      title={
        <MarketLabel name={panels.rankings} asOf={hasRows ? data?.feed.as_of : undefined} title={feedLabel(data?.feed) || undefined} />
      }
      feed={data?.feed}
      meta={hasRows ? '' : undefined}
      headerEnd={
        hasRows && (
          <>
            <span className='rank-column rank-speed' aria-hidden='true'>
              {copy.riseSpeed}
            </span>
            <span className='rank-column' aria-hidden='true'>
              {copy.changePct}
            </span>
          </>
        )
      }
      className='rankings-panel'
    >
      {hasRows ? groups : <OpeningEmpty>{groups}</OpeningEmpty>}
    </Panel>
  )
})
