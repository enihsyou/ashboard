import { useId, useRef, type CSSProperties, type PointerEvent } from 'react'
import { largeFilterForIndex, resolveLargeFilter, snapLargeIndex, type LargeFilter, type LargeThresholds } from './profile-intraday'
import { largeRule, minimumLabel } from './profile-labels'

// Matches --slider-thumb-size in price-profile.css so magnetic snapping aligns with the rendered marks.
const sliderThumbSize = 14

type Props = {
  filter: LargeFilter
  thresholds?: LargeThresholds
  supported: boolean
  onChange: (next: LargeFilter) => void
}

export function ProfileFilter({ filter, thresholds, supported, onChange }: Props) {
  const id = useId()
  const pointerX = useRef<number | null>(null)
  const disabled = !supported || !thresholds
  const { max, index, recommendedIndex, minimum, isRecommended } = resolveLargeFilter(filter, thresholds)
  const active = !disabled && index > 0
  const value = minimum ? '≥ ' + minimumLabel(minimum) : '关闭'
  const label = disabled ? '—' : value
  const valueText = disabled ? '当前不可筛选' : value + (isRecommended ? '（推荐）' : '')
  const title = thresholds ? `${largeRule} 菱形标记为所选交易日推荐门槛（${minimumLabel(thresholds.recommended)}）。` : largeRule

  function snappedIndex(rawIndex: number, clientX: number, input: HTMLInputElement) {
    const rect = input.getBoundingClientRect()
    return snapLargeIndex(rawIndex, clientX - rect.left, rect.width, sliderThumbSize, max, recommendedIndex)
  }

  function applyIndex(nextIndex: number, input?: HTMLInputElement) {
    if (input && input.valueAsNumber !== nextIndex) input.value = String(nextIndex)
    if (nextIndex !== index) onChange(largeFilterForIndex(nextIndex, thresholds))
  }

  function beginPointer(event: PointerEvent<HTMLInputElement>) {
    if (disabled || !event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return
    pointerX.current = event.clientX
    const snapped = snappedIndex(index, event.clientX, event.currentTarget)
    if (snapped !== index) applyIndex(snapped, event.currentTarget)
  }

  function movePointer(event: PointerEvent<HTMLInputElement>) {
    if (pointerX.current === null || disabled || !event.isPrimary) return
    if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) return endPointer()
    pointerX.current = event.clientX
    const snapped = snappedIndex(index, event.clientX, event.currentTarget)
    if (snapped !== index) applyIndex(snapped, event.currentTarget)
  }

  function endPointer() {
    pointerX.current = null
  }

  function handleChange(event: React.ChangeEvent<HTMLInputElement>) {
    if (disabled) return
    const input = event.currentTarget
    const raw = input.valueAsNumber
    const next = pointerX.current === null ? raw : snappedIndex(raw, pointerX.current, input)
    applyIndex(next, input)
  }

  const sliderStyle = {
    '--attr-min': 0,
    '--attr-max': max,
    '--control-value': index,
  } as CSSProperties

  return (
    <div
      className='profile-filter'
      title={title}
      data-active={active || undefined}
      data-recommended={(active && isRecommended) || undefined}
      data-disabled={disabled || undefined}
    >
      <label htmlFor={id}>大额</label>
      <div className='profile-filter-track'>
        <input
          id={id}
          className='profile-filter-slider'
          type='range'
          min={0}
          max={max}
          step={1}
          value={index}
          disabled={disabled}
          aria-valuetext={valueText}
          style={sliderStyle}
          onPointerDown={beginPointer}
          onPointerMove={movePointer}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          onLostPointerCapture={endPointer}
          onBlur={endPointer}
          onKeyDown={endPointer}
          onChange={handleChange}
        />
        <div className='profile-filter-marks' aria-hidden='true'>
          <span className='profile-filter-dot' style={{ left: '0%' }} data-passed={active || undefined} />
          {recommendedIndex !== undefined && (
            <span
              className='profile-filter-recommended'
              style={{ left: `${(recommendedIndex / max) * 100}%` }}
              data-passed={(active && index >= recommendedIndex) || undefined}
            />
          )}
          {recommendedIndex !== max && (
            <span className='profile-filter-dot' style={{ left: '100%' }} data-passed={(active && index === max) || undefined} />
          )}
        </div>
      </div>
      <span className='profile-filter-value'>
        {active && isRecommended && <span className='profile-filter-badge'>推荐</span>}
        {label}
      </span>
    </div>
  )
}
