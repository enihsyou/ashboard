import { memo, type CSSProperties } from 'react'
import { RollingNumber } from '../ui/RollingNumber'
import { formatDelta } from '../presentation'
import { pipFormats, pipSize, slideDuration, slideRow, sparkScale, stagger, type PipQuote, type PipLayout, type PipRoll } from './pip-frame'
import type { SecurityRef } from '../contract'

type Spark = ReturnType<typeof pipSize>['row']['spark']

function Sparkline({ quote, spark }: { quote?: PipQuote; spark: Spark }) {
  if (!quote?.points.length) return <svg />
  const { points, previous_close: base } = quote
  const { left, right, halfHeight } = spark
  const { low, high, position, priceY } = sparkScale(points, spark)
  const [x, y] = position(points[0]!)
  return (
    <svg viewBox={`${left} ${-halfHeight} ${right - left} ${2 * halfHeight}`} preserveAspectRatio='none' aria-hidden='true'>
      {base != null && base >= low && base <= high && (
        <line
          x1={left}
          x2={right}
          y1={priceY(base)}
          y2={priceY(base)}
          stroke='var(--muted)'
          strokeDasharray='2 2'
          vectorEffect='non-scaling-stroke'
        />
      )}
      {points.length === 1 ? (
        <circle cx={x} cy={y} r='1.5' fill='currentColor' />
      ) : (
        <polyline
          points={points.map(position).join(' ')}
          stroke='currentColor'
          strokeWidth='1.5'
          fill='none'
          vectorEffect='non-scaling-stroke'
        />
      )}
    </svg>
  )
}

const Quote = memo(function Quote({ security, quote, spark }: { security: SecurityRef; quote?: PipQuote; spark: Spark }) {
  const { price, change } = pipFormats(security.kind)
  return (
    <>
      <span title={security.name}>{security.name}</span>
      <Sparkline quote={quote} spark={spark} />
      <RollingNumber value={quote?.price} displayed={price(quote?.price)} />
      <RollingNumber value={quote?.change_pct} displayed={formatDelta(quote?.change_pct, '%')} />
      <RollingNumber value={quote?.change} displayed={change(quote?.change)} />
    </>
  )
})

type Frame = {
  layout: PipLayout
  quotes: Map<string, PipQuote>
  index: number
  progress: number
  rolls: Map<string, PipRoll>
}

export function DocumentPip({ layout, quotes, index, progress, rolls }: Frame) {
  const {
    rows,
    row: { spark },
  } = pipSize(layout)
  const { pinned, pages } = layout
  const current = pages[index]!
  const next = pages[(index + 1) % pages.length]!
  const elapsed = progress * slideDuration(layout, index)
  const items = Array.from({ length: rows }, (_, row) => {
    const i = row - pinned.length
    const { arriving, alpha, offset } = slideRow(elapsed - i * stagger)
    const security = pinned[row] ?? (arriving ? next : current)[i]
    if (!security) return null
    const { symbol } = security
    const quote = quotes.get(symbol)
    const roll = rolls.get(symbol)
    const color = !quote?.change ? 'ink' : quote.change > 0 ? 'up' : 'down'
    const style = { gridRow: row + 1, color: `var(--${color})`, opacity: i < 0 ? 1 : alpha, translate: i < 0 ? undefined : `0 ${offset}px` }
    return (
      <div key={symbol} style={style}>
        {roll && <i key={roll.start} style={{ color: (quote?.price ?? 0) > (roll.before.price ?? 0) ? 'var(--up)' : 'var(--down)' }} />}
        <Quote security={security} quote={quote} spark={spark} />
      </div>
    )
  })
  return (
    <main className='document-pip' data-card={rows === 1} style={{ '--rows': rows } as CSSProperties}>
      {items}
    </main>
  )
}
