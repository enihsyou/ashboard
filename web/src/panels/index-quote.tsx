import { useLayoutEffect, useRef } from 'react'
import type { Quote } from '../contract'
import { formatDelta, formatPrice, tone } from '../presentation'
import { NumberFlash } from '../NumberFlash'

export function IndexQuote({ quote, fitPrice }: { quote?: Quote; fitPrice?: boolean }) {
  const pointFigure = useRef<HTMLElement>(null)
  const price = quote?.price
  const displayed = formatPrice(price)
  const numbers = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const figure = pointFigure.current
    const column = numbers.current?.parentElement
    if (!fitPrice || !figure || !column) return

    const fit = () => {
      figure.style.fontSize = ''
      const room = column.getBoundingClientRect().width
      const width = figure.getBoundingClientRect().width
      if (width > room && room > 0) {
        const fontSize = parseFloat(getComputedStyle(figure).fontSize)
        figure.style.fontSize = `${fontSize * room / width}px`
      }
    }

    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(column)
    document.fonts.addEventListener('loadingdone', fit)
    return () => {
      observer.disconnect()
      document.fonts.removeEventListener('loadingdone', fit)
      figure.style.fontSize = ''
    }
  }, [displayed, fitPrice])

  return (
    <div className={`index-meta ${tone(quote?.change_pct)}`} ref={numbers}>
      <strong className="index-price" ref={pointFigure}>
        <NumberFlash key={quote?.symbol} value={price} displayed={displayed} directional />
        {displayed}
      </strong>
      <span className="index-change">
        <span>{formatDelta(quote?.change_pct, '%')}</span>
        {quote?.change != null && <span>{formatDelta(quote.change)}</span>}
      </span>
    </div>
  )
}
