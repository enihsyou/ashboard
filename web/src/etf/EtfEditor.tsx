import type { SecurityRef } from '../contract'
import { SecurityPicker } from '../securities/SecurityPicker'
import { useSecuritySearch } from '../securities/use-security-search'
import { useState } from 'react'
import { ruleSpecs, type Rule } from '../alerts/alert-book'
import { quoteGroups, type Group } from '../alerts/alert-rules'
import { BreakoutEditor } from '../alerts/BreakoutEditor'
import { QuoteRules, RuleTabs } from '../alerts/RulePanel'
import { useQuoteView } from '../securities/use-quote-view'

const groups = quoteGroups('etf')

type Props = {
  live: boolean
  rules: Rule[]
  date?: string | null
  onChange: (rules: Rule[]) => void
}

export function EtfEditor({
  funds,
  selected,
  onSelect,
  live,
  rules,
  onChange,
  date,
}: Props & {
  funds: SecurityRef[]
  selected?: SecurityRef
  onSelect: (fund: SecurityRef) => void
}) {
  const [group, setGroup] = useState<Group | 'breakout'>(groups[0]!)
  const targets = selected && !funds.some(item => item.symbol === selected.symbol) ? [selected, ...funds] : funds
  const search = useSecuritySearch({ targets, category: 'etf' })
  const editor = group === 'breakout' ? group : group.id

  return (
    <>
      <div className='alert-target'>
        <SecurityPicker
          label='监控 ETF'
          placeholder='输入 ETF 代码或名称'
          value={selected}
          onSelect={onSelect}
          search={search}
          count={symbol => rules.filter(r => r.target.symbol === symbol && ruleSpecs[r.kind].editor === editor).length}
        />
      </div>
      <RuleTabs groups={groups} group={group} onChange={setGroup} />
      {selected && (
        <EtfQuoteRules
          key={selected.symbol + date}
          target={selected}
          group={group}
          date={date}
          live={live}
          rules={rules}
          onChange={onChange}
        />
      )}
    </>
  )
}

function EtfQuoteRules({ target, group, date, live, rules, onChange }: Props & { target: SecurityRef; group: Group | 'breakout' }) {
  const { symbol } = target
  const { quote, loading } = useQuoteView(date, symbol, live)
  if (group === 'breakout')
    return (
      <BreakoutEditor
        key={symbol}
        target={target}
        price={quote?.price ?? undefined}
        previousClose={quote?.previous_close}
        points={quote?.points}
        {...{ date, rules, onChange }}
      />
    )
  return <QuoteRules key={group.id} target={target} groups={[group]} {...{ rules, date, loading, quote, onChange }} />
}
