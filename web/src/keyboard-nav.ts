type Bounds = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>
type Direction = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'

/** 选取指定方向的焦点目标，优先考虑同行或同列的候选区域。 */
export function nearest<T extends Bounds>(from: Bounds, candidates: T[], direction: Direction) {
  const horizontal = direction === 'ArrowLeft' || direction === 'ArrowRight'
  const start = horizontal ? 'top' : 'left'
  const end = horizontal ? 'bottom' : 'right'
  let best: T | undefined
  let distance = Infinity
  for (const rect of candidates) {
    if (rect.right <= rect.left || rect.bottom <= rect.top) continue
    const gap = {
      ArrowLeft: from.left - rect.right,
      ArrowRight: rect.left - from.right,
      ArrowUp: from.top - rect.bottom,
      ArrowDown: rect.top - from.bottom,
    }[direction]
    if (gap < 0) continue
    // Prefer the same row/column, then the closest edge and center alignment.
    const offset = Math.max(0, from[start] - rect[end], rect[start] - from[end])
    const centers = Math.abs(from[start] + from[end] - rect[start] - rect[end]) / 2
    if (offset > gap && offset > (from[end] - from[start]) / 2) continue
    const score = gap + 3 * offset + centers * 0.15
    if (score < distance) {
      best = rect
      distance = score
    }
  }
  return best
}

export function ignoreKey(event: KeyboardEvent) {
  return event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey
}

const menus =
  '.clock-options[data-open=true], #media-options:not([hidden]), .review-choices, .watchlist-popover[data-open=true], :popover-open'
const rows = '.rank-row, li[data-event-id]'

export function initialStop(stops: HTMLElement[]) {
  return stops.find(node => node.matches('#mainIndex .charts-plot')) ?? stops[0]
}

function moveFocus(frame: HTMLElement, active: HTMLElement | null, direction: Direction) {
  if (active?.matches(rows) && (direction === 'ArrowUp' || direction === 'ArrowDown')) {
    const list = Array.from(active.closest('.dashboard-panel')!.querySelectorAll<HTMLElement>(rows))
    const next = list[list.indexOf(active) + (direction === 'ArrowUp' ? -1 : 1)]
    if (next) return next.focus({ preventScroll: next.hasAttribute('data-event-id') })
  }

  const stops = Array.from(frame.querySelectorAll<HTMLElement>('button, input, [tabindex="0"]')).filter(
    node =>
      node.tabIndex >= 0 && !node.matches(':disabled') && !node.closest('[inert]') && node.checkVisibility({ visibilityProperty: true }),
  )
  if (!active) return initialStop(stops)?.focus()

  const candidates = stops.map(node => {
    // A scrollable list occupies its viewport even when its Tab stop has scrolled out.
    const rect = (node.closest('.anomaly-list, .rankings-panel') ?? node).getBoundingClientRect()
    return { node, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
  })
  nearest(active.getBoundingClientRect(), candidates, direction)?.node.focus()
}

export function dashboardKey(event: KeyboardEvent, showHelp: () => void) {
  if (event.key === 'Tab' || ignoreKey(event) || document.querySelector('dialog[open]')) return
  const frame = document.querySelector<HTMLElement>('.dashboard-frame')
  const target = document.activeElement
  if (!frame || target?.closest('input, textarea, select, [contenteditable], ' + menus)) return
  const active = target instanceof HTMLElement && frame.contains(target) ? target : null
  const key = event.key.toLowerCase()
  const selector = key === 'r' ? '.review-trigger' : key === ',' ? '.clock-settings' : key === 'p' ? '.anomaly-pause' : undefined
  const button = selector && frame.querySelector<HTMLButtonElement>(selector)
  if (document.querySelector(menus) && !(button && button === active && button.ariaExpanded === 'true')) return

  if (key === '?') {
    if (!event.repeat) showHelp()
  } else if (button) {
    if (!event.repeat) {
      if (key !== 'p') button.focus()
      button.click()
    }
  } else if (key === 'escape' && active) {
    active.blur()
  } else if (event.key === 'Enter' && active?.matches(rows)) {
    active.querySelector<HTMLButtonElement>('.security-name')?.click()
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    moveFocus(frame, active, event.key)
  } else return
  event.preventDefault()
}

/** 将读图按键换成数据下标，左右移动到边界即停。无数据或不处理该键时返回 undefined。 */
export function inspectionIndex(key: string, count: number, current: number) {
  if (!count) return
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === 'Enter') return current
  if (key === 'ArrowLeft') return Math.max(0, Math.min(count - 1, current) - 1)
  if (key === 'ArrowRight') return Math.min(count - 1, current + 1)
}
