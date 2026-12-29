import { Icon } from '../ui/Icon'
import { date, price, range, rangeEnd } from './profile-labels'
import type { PriceBands } from './price-profile'

type Actions = {
  bands: PriceBands
  pickPeak: () => void
  pickClose: () => void
  drawing: boolean
  toggleDrawing: () => void
  back?: () => void
  reset?: () => void
}

export function ProfileActions({ actions }: { actions?: Actions }) {
  const { bands, pickPeak, pickClose, drawing = false, toggleDrawing, back, reset } = actions ?? {}
  const { close, closeDay, days } = bands?.history ?? {}
  const closeDate = closeDay && closeDay !== days?.at(-1) ? date(closeDay) : undefined
  const closePrice = close === undefined ? '—' : price(close)
  const placeholder = <i className='profile-value-placeholder' />
  const emptyPeak = bands ? ' —' : placeholder
  return (
    <div className='profile-controls profile-actions'>
      <button
        className='profile-peak'
        disabled={!bands?.peak.total}
        title={bands?.peak.total ? `${range(bands.peak.low, bands.step)} 元` : undefined}
        onClick={pickPeak}
      >
        峰值
        {bands?.peak.total ? (
          <>
            {' '}
            {price(bands.peak.low)}
            <span>{rangeEnd(bands.peak.low, bands.step)}</span>
          </>
        ) : (
          emptyPeak
        )}
      </button>
      <button className='profile-close' disabled={close === undefined} title={closeDate} onClick={pickClose}>
        {closeDate && <span>{closeDate} </span>}收盘{bands ? ` ${closePrice}` : placeholder}
      </button>
      <button
        className='profile-zoom'
        disabled={!bands}
        aria-pressed={drawing}
        aria-label='框选放大'
        title='框选放大'
        onClick={toggleDrawing}
      >
        <Icon size={16}>
          <path d='M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6M8 12h8m-4-4v8' />
        </Icon>
      </button>
      <button aria-label='上一步' title='上一步 (Esc)' disabled={!back} onClick={back}>
        <Icon size={16}>
          <path d='m9 5-6 6 6 6M3 11h11a6 6 0 0 1 6 6v2' />
        </Icon>
      </button>
      <button disabled={!reset} onClick={reset}>
        全景
      </button>
    </div>
  )
}
