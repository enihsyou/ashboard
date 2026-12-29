import { chartTitles } from '../copy'
import { SegmentedControl } from '../ui/SegmentedControl'

const views = [
  { key: 'candles', title: chartTitles.candles },
  { key: 'profile', title: chartTitles.profile },
] as const
type View = (typeof views)[number]['key']

export function StockChartViews({ value, onChange }: { value: View; onChange: (view: View) => void }) {
  return <SegmentedControl className='stock-views' aria-label='个股图表' options={views} value={value} onChange={onChange} />
}
