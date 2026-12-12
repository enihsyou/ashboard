import { useEffect, useId, useRef, useState } from 'react'
import './styles/alert-stock-picker.css'

type StockOption = { symbol: string, name: string, count: number }

export function AlertStockPicker({ value, options, onChange }: {
  value: string
  options: StockOption[]
  onChange: (symbol: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const selected = options.find(option => option.symbol === value)

  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  useEffect(() => {
    if (open) list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  function show() {
    setActive(Math.max(0, options.findIndex(option => option.symbol === value)))
    setOpen(true)
  }

  function choose(index: number) {
    const option = options[index]
    if (option) onChange(option.symbol)
    setOpen(false)
  }

  return <div className="alert-stock-picker" ref={root}>
    <button type="button" role="combobox" className="alert-stock-picker-trigger" aria-label="监控对象"
      aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined}
      aria-activedescendant={open && options[active] ? `${id}-${active}` : undefined}
      onClick={() => open ? setOpen(false) : show()}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          if (!open) show()
          else setActive(index => Math.max(0, Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))))
        } else if (open && (event.key === 'Home' || event.key === 'End')) {
          event.preventDefault()
          setActive(event.key === 'Home' ? 0 : options.length - 1)
        } else if (open && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault()
          choose(active)
        } else if (event.key === 'Tab') setOpen(false)
      }}>
      {selected && <>
        <span>{selected.name}</span><span className="alert-stock-picker-code">{selected.symbol.slice(-6)}</span>
        {selected.count > 0 && <span className="alert-stock-picker-count">({selected.count})</span>}
      </>}
    </button>
    {open && <div className="alert-stock-picker-list" id={id} role="listbox" aria-label="监控对象" ref={list}>
      {options.map((option, index) => <div key={option.symbol} id={`${id}-${index}`} role="option"
        aria-selected={option.symbol === value} data-active={index === active}
        onPointerMove={() => setActive(index)} onClick={() => choose(index)}>
        <span>{option.name}</span><span className="alert-stock-picker-code">{option.symbol.slice(-6)}</span>
        <span className="alert-stock-picker-count">{option.count ? `(${option.count})` : ''}</span>
      </div>)}
    </div>}
  </div>
}
