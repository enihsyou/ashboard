import { batchGroups, columns, setAlerts, type Cell } from './alert-batch'
import { periodLabel } from './breakout'
import type { Rule } from './alert-engine'
import { SettingsDialog } from './SettingsDialog'
import type { WatchStock } from './stock-catalog'
import { Switch } from './Switch'

type Props = {
  rules: Rule[]
  watchlist: WatchStock[]
  anomalies: boolean
  onChange: (rules: Rule[]) => void
  onClose: () => void
}

export function AlertBatch({ rules, watchlist, anomalies, onChange, onClose }: Props) {
  const groups = batchGroups(watchlist, rules, anomalies)
  const all = groups.flatMap(group => group.rows.flatMap(row => row.cells))
  const visible = columns.filter(column => all.some(cell => cell.kind === column.kind))

  function toggle(label: string, cells: Cell[], heading?: string) {
    if (!cells.length) return null
    const checked = cells.every(cell => cell.checked)
    const partial = !checked && cells.some(cell => cell.checked || cell.partial)
    return <Switch label={heading} aria-label={label} checked={checked} partial={partial}
      onChange={enabled => onChange(setAlerts(rules, cells, enabled))} />
  }

  return <SettingsDialog title="批量管理" controls={null} onClose={onClose}>
    <table className="alert-batch">
      <thead><tr>
        <th scope="col">{toggle('全部报警', all, '全部')}</th>
        {visible.map(({ kind, label }) => <th scope="col" key={kind}>{label}</th>)}
      </tr></thead>
      {groups.map(({ title, rows }) => {
        const covered = new Map<string, number>()
        return <tbody key={title}>
          <tr className="batch-group">
            <th scope="rowgroup" colSpan={visible.length + 1}>{title}</th>
          </tr>
          {rows.map(({ symbol, name, cells }) => <tr key={symbol}>
            <th scope="row">{name}</th>
            {visible.map(({ kind, label }) => {
              const span = covered.get(kind) ?? 0
              if (span > 0) {
                covered.set(kind, span - 1)
                return null
              }
              const cell = cells.find(item => item.kind === kind)
              if (cell?.rowSpan && cell.rowSpan > 1) covered.set(kind, cell.rowSpan - 1)
              return <td key={kind} rowSpan={cell?.rowSpan}>{cell && <label>
                <input type="checkbox" aria-label={(cell.label ?? name) + label} checked={cell.checked}
                  ref={input => { if (input) input.indeterminate = cell.partial }}
                  onChange={event => onChange(setAlerts(rules, [cell], event.currentTarget.checked))} />
                {cell.periods && <small>{cell.periods.map(periodLabel).join(' ')}</small>}
              </label>}</td>
            })}
          </tr>)}
        </tbody>
      })}
    </table>
  </SettingsDialog>
}
