import { batchGroups, columns, setAlerts, type Cell } from './alert-batch'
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
        {visible.map(({ kind, label }) => <th scope="col" key={kind}>
          {toggle('全部' + label, all.filter(cell => cell.kind === kind), label)}
        </th>)}
      </tr></thead>
      {groups.map(({ title, rows }) => <tbody key={title}>
        <tr className="batch-group">
          <th scope="rowgroup">{toggle(title + '全部报警', rows.flatMap(row => row.cells), title)}</th>
          {visible.map(({ kind, label }) => <td key={kind}>
            {toggle(title + '全部' + label, rows.flatMap(row => row.cells.filter(cell => cell.kind === kind)))}
          </td>)}
        </tr>
        {rows.map(({ symbol, name, cells }) => <tr key={symbol}>
          <th scope="row">{name}</th>
          {visible.map(({ kind, label }) => {
            const cell = cells.find(item => item.kind === kind)
            return <td key={kind}>{cell && <label>
              <input type="checkbox" aria-label={name + label} checked={cell.checked}
                ref={input => { if (input) input.indeterminate = cell.partial }}
                onChange={event => onChange(setAlerts(rules, [cell], event.currentTarget.checked))} />
            </label>}</td>
          })}
        </tr>)}
      </tbody>)}
    </table>
  </SettingsDialog>
}
