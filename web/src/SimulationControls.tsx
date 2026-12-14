import type { MarketSnapshot } from './contract'
import { advanceSimulation, createSimulation } from './simulated-market'

export function SimulationControls({ snapshot, onChange }: {
  snapshot: MarketSnapshot
  onChange: (next: MarketSnapshot) => void
}) {
  const closed = snapshot.phase === 'closed'
  function randomize() {
    let next = snapshot
    for (let i = 0; i < 30 && next.phase !== 'closed'; i++) next = advanceSimulation(next, 'random')
    onChange(next)
  }

  return <div className="index-tile simulation-controls" role="group" aria-label="模拟分时">
    <button type="button" className="positive" disabled={closed} title="上涨一分钟"
      onClick={() => onChange(advanceSimulation(snapshot, 'up'))}>上涨</button>
    <button type="button" className="negative" disabled={closed} title="下跌一分钟"
      onClick={() => onChange(advanceSimulation(snapshot, 'down'))}>下跌</button>
    <button type="button" disabled={closed} onClick={randomize}>随机 30 分钟</button>
    <button type="button" disabled={!snapshot.turnover.points.length}
      onClick={() => onChange(createSimulation(snapshot.trade_date!, snapshot))}>清空</button>
  </div>
}
