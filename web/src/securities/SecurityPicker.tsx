import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { SecurityRef } from '../contract'
import { OverlayScrollbar } from '../ui/OverlayScrollbar'
import type { useSecuritySearch } from './use-security-search'
import '../styles/security-picker.css'

type Choice = Pick<SecurityRef, 'symbol' | 'name'>
type Search = ReturnType<typeof useSecuritySearch>

function code(item: Choice) {
  return 'kind' in item ? item.symbol.slice(2) : item.symbol
}

/** 复用证券与模拟指数的搜索交互。已在本地备齐的名录无需提供重试操作。 */
export function SecurityPicker<T extends Choice>({
  label,
  placeholder,
  children,
  search,
  onSelect,
  value,
  count,
  inputRef,
  onQuery,
  inline = false,
}: {
  label: string
  placeholder?: string
  children?: ReactNode
  search: Pick<Search, 'query' | 'setQuery' | 'empty'> & Partial<Pick<Search, 'failed' | 'retry'>> & { choices: T[] }
  onSelect: (security: T) => void
  value?: T
  count?: (symbol: string) => number
  inputRef?: RefObject<HTMLInputElement | null>
  onQuery?: (query: string) => void
  inline?: boolean
}) {
  const { query, choices, failed, retry, empty } = search
  const id = useId()
  const localInput = useRef<HTMLInputElement>(null)
  const input = inputRef ?? localInput
  const list = useRef<HTMLDivElement>(null)
  // 组合开始和首个输入事件可能在同一次渲染前到达。
  const composing = useRef(false)
  const [draft, setDraft] = useState<string>()
  const [focused, focus] = useState(false)
  const [highlighted, highlight] = useState(-1)
  const active = highlighted < choices.length ? highlighted : -1
  const open = (inline || focused) && !!choices.length

  useEffect(() => {
    if (!inline && open && active >= 0) list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [active, open, inline])

  function commitQuery(text: string) {
    composing.current = false
    setDraft(undefined)
    highlight(-1)
    if (text === query) return
    search.setQuery(text)
    onQuery?.(text)
  }

  function edit(text: string) {
    focus(true)
    if (composing.current) setDraft(text)
    else commitQuery(text)
  }

  function choose(item: T) {
    commitQuery('')
    onSelect(item)
    if (inline) input.current?.focus()
    else focus(false)
  }

  function navigateInput(event: React.KeyboardEvent<HTMLInputElement>) {
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    const { key } = event
    if (key === 'Escape' && (query || (!inline && open))) {
      event.preventDefault()
      event.stopPropagation()
      commitQuery('')
      focus(false)
    } else if (choices.length && (key === 'ArrowDown' || key === 'ArrowUp')) {
      event.preventDefault()
      focus(true)
      if (inline) list.current?.querySelector('button')?.focus()
      else if (key === 'ArrowDown') highlight(Math.min(active + 1, choices.length - 1))
      else highlight(active < 0 ? choices.length - 1 : Math.max(0, active - 1))
    } else if (open && !query && (key === 'Home' || key === 'End')) {
      event.preventDefault()
      highlight(key === 'Home' ? 0 : choices.length - 1)
    } else if (key === 'Enter' && open) {
      event.preventDefault()
      choose(choices[active] ?? choices[0]!)
    }
  }

  function navigateOptions(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const row = (event.target as HTMLElement).closest('button')
    const next = event.key === 'ArrowDown' ? row?.nextElementSibling : row?.previousElementSibling
    if (next instanceof HTMLButtonElement) next.focus()
    else if (event.key === 'ArrowUp') input.current?.focus()
  }

  function focusInput() {
    focus(true)
    if (value) highlight(choices.findIndex(item => item.symbol === value.symbol))
  }

  function blurInput() {
    focus(false)
    commitQuery(inline ? query : '')
  }

  const total = value && count?.(value.symbol)
  const selected = value && value.name + ' ' + code(value) + (total ? ' (' + total + ')' : '')
  return (
    <div className='security-picker' data-inline={inline} data-selected={!!value}>
      {children}
      <input
        ref={input}
        type={inline ? 'search' : 'text'}
        role='combobox'
        autoComplete='off'
        value={draft ?? query}
        aria-label={label}
        placeholder={selected ?? placeholder ?? '输入代码或名称'}
        aria-autocomplete='list'
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open && choices[active] ? id + '-' + active : undefined}
        onFocus={focusInput}
        onClick={() => focus(true)}
        onBlur={blurInput}
        onCompositionStart={() => void (composing.current = true)}
        onCompositionEnd={event => commitQuery(event.currentTarget.value)}
        onChange={event => edit(event.currentTarget.value)}
        onKeyDown={navigateInput}
      />
      {open && (
        <div
          className='security-options'
          id={id}
          role='listbox'
          aria-label={label}
          ref={list}
          onMouseDown={event => event.preventDefault()}
          onKeyDown={navigateOptions}
        >
          {choices.map((item, index) => {
            const rules = count?.(item.symbol)
            return (
              <button
                type='button'
                key={item.symbol}
                id={id + '-' + index}
                role='option'
                tabIndex={inline ? 0 : -1}
                aria-selected={value ? value.symbol === item.symbol : active === index}
                data-active={active === index}
                onPointerMove={inline ? undefined : () => highlight(index)}
                onClick={() => choose(item)}
              >
                <span className='security-name-text'>{item.name}</span>
                <span className='security-code'>
                  {inline && 'kind' in item && item.kind === 'etf' && <small>ETF </small>}
                  {code(item)}
                </span>
                {!!rules && <small>({rules})</small>}
              </button>
            )
          })}
          {!inline && <OverlayScrollbar />}
        </div>
      )}
      {failed ? (
        <button type='button' className='security-retry' onClick={retry}>
          部分名录查询失败，点击重试
        </button>
      ) : (
        empty && (inline || focused) && <small role='status'>没有匹配项</small>
      )}
    </div>
  )
}
