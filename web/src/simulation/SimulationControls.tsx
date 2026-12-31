import { breadthLabels, copy } from '../copy'
import { advanceSimulation, createSimulation, type SimulatedMarket } from './simulated-market'

export function SimulationControls({ snapshot, onChange }: { snapshot: SimulatedMarket; onChange: (next: SimulatedMarket) => void }) {
  const closed = snapshot.phase === 'closed'
  function randomize() {
    let next = snapshot
    for (let i = 0; i < 30 && next.phase !== 'closed'; i++) next = advanceSimulation(next, 'random')
    onChange(next)
  }

  return (
    <div className='index-tile simulation-controls' role='group' aria-label={copy.simulation}>
      <button
        type='button'
        className='positive'
        disabled={closed}
        title='上涨一分钟'
        onClick={() => onChange(advanceSimulation(snapshot, 'up'))}
      >
        {breadthLabels.up}
      </button>
      <button
        type='button'
        className='negative'
        disabled={closed}
        title='下跌一分钟'
        onClick={() => onChange(advanceSimulation(snapshot, 'down'))}
      >
        {breadthLabels.down}
      </button>
      <button type='button' disabled={closed} onClick={randomize}>
        随机 30 分钟
      </button>
      <button
        type='button'
        disabled={!snapshot.turnover.points.length}
        onClick={() => onChange(createSimulation(snapshot.trade_date!, snapshot))}
      >
        清空
      </button>
    </div>
  )
}
