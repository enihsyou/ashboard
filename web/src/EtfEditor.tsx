import type { SecurityRef } from './contract'
import { SecurityPicker } from './SecurityPicker'
import { useSecuritySearch } from './use-security-search'
import { useState } from 'react'
import { ruleSpecs, type Rule } from './alert-book'
import { quoteGroups, type Group } from './alert-rules'
import { BreakoutEditor } from './BreakoutEditor'
import { QuoteRules } from './RulePanel'
import { useQuoteView } from './use-quote-view'

const groups = quoteGroups('etf')

type Props = {
  live: boolean
  rules: Rule[]
  date?: string | null
  onChange: (rules: Rule[]) => void
}

export function EtfEditor({ funds, initialFund, live, rules, onChange, date }: Props & {
  funds: SecurityRef[]
  initialFund?: SecurityRef
}) {
  const [group, setGroup] = useState<Group | 'breakout'>(groups[0]!)
  const [selected, select] = useState(initialFund ?? funds[0])
  const targets = selected && !funds.some(item => item.symbol === selected.symbol) ? [selected, ...funds] : funds
  const search = useSecuritySearch({ targets, category: 'ETF' })
  const editor = group === 'breakout' ? group : group.id

  return <>
    <div className="alert-target">
      <SecurityPicker label="监控 ETF" placeholder="输入 ETF 代码或名称" value={selected} onSelect={select}
        search={search}
        count={symbol => rules.filter(r => r.target.symbol === symbol && ruleSpecs[r.kind].editor === editor).length} />
    </div>
    <div className="alert-types">
      {groups.map(tab => <button key={tab.id} aria-pressed={group === tab}
        onClick={() => setGroup(tab)}>{tab.title}</button>)}
      <button aria-pressed={group === 'breakout'} onClick={() => setGroup('breakout')}>涨跌平</button>
    </div>
    {selected && <EtfQuoteRules key={selected.symbol + date} target={selected} group={group} date={date}
      live={live} rules={rules} onChange={onChange} />}
  </>
}

function EtfQuoteRules({ target, group, date, live, rules, onChange }: Props & { target: SecurityRef; group: Group | 'breakout' }) {
  const { symbol } = target
  const { quote, loading } = useQuoteView(date, symbol, live)
  if (group === 'breakout') return <BreakoutEditor key={symbol} target={target}
    price={quote?.price ?? undefined} previousClose={quote?.previous_close} points={quote?.points} {...{ date, rules, onChange }} />
  return <QuoteRules key={group.id} target={target} groups={[group]}
    {...{ rules, date, loading, quote, onChange }} />
}
