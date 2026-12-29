import { useLayoutEffect, useRef } from 'react'
import type { Quote } from '../contract'
import { formatDelta, formatPrice, tone } from '../presentation'
import { RollingNumber } from '../ui/RollingNumber'

export function IndexQuote({ quote, fitRows }: { quote?: Quote; fitRows?: boolean }) {
  const pointFigure = useRef<HTMLElement>(null)
  const changeFigure = useRef<HTMLSpanElement>(null)
  const price = quote?.price
  const displayed = formatPrice(price)
  const percent = formatDelta(quote?.change_pct, '%')
  const change = quote?.change == null ? null : formatDelta(quote.change)
  const numbers = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const pointRow = pointFigure.current
    const changeRow = changeFigure.current
    const column = numbers.current
    if (!fitRows || !pointRow || !changeRow || !column) return
    const rows = [
      [pointRow, 14],
      [changeRow, 10],
    ] as const

    const fit = () => {
      const room = column.getBoundingClientRect().width
      if (room <= 0) return
      for (const [row, minimum] of rows) {
        row.style.fontSize = ''
        const width = row.getBoundingClientRect().width
        if (width > room) {
          const fontSize = parseFloat(getComputedStyle(row).fontSize)
          row.style.fontSize = `${Math.max(minimum, (fontSize * room) / width)}px`
        }
      }
    }

    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(column)
    document.fonts.addEventListener('loadingdone', fit)
    return () => {
      observer.disconnect()
      document.fonts.removeEventListener('loadingdone', fit)
      for (const [row] of rows) row.style.fontSize = ''
    }
  }, [displayed, percent, change, fitRows])

  return (
    <div className={`index-meta ${tone(quote?.change_pct)}`} ref={numbers}>
      <strong className='index-price' ref={pointFigure}>
        <RollingNumber key={quote?.symbol} value={price} displayed={displayed} />
      </strong>
      <span className='index-change' ref={changeFigure}>
        <span>{percent}</span>
        {change !== null && <span>{change}</span>}
      </span>
    </div>
  )
}
