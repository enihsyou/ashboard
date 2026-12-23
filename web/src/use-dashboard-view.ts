import { marketNow } from './market-time.ts'
import { useMemo, useState } from 'react'
import type { MarketView } from './market-sync'
import { analyzeEtfs, etfOverlay, type EtfAnalysis, type EtfOverlay } from './etf'
import { canReplay, replaySnapshot, replayTimes } from './replay'
import { replayStocks } from './stock-series'
import { createSimulation, type SimulatedMarket } from './simulated-market'
import type { useMarketStream } from './use-market-stream'

const beijingDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' })

type Stream = ReturnType<typeof useMarketStream>
type View =
  | { kind: 'paused'; at: number; stream: Stream; etfs: EtfOverlay }
  | { kind: 'replay'; source: MarketView; times: string[]; etfs: EtfAnalysis }
  | { kind: 'simulation'; snapshot: SimulatedMarket }

// The live stream keeps feeding alerts while the viewer inspects a frozen frame.
export function useDashboardView(stream: Stream, review: MarketView | undefined, funds: EtfAnalysis) {
  const [view, setView] = useState<View>()
  const [frame, seek] = useState(0)
  const pause = view?.kind === 'paused' ? view : undefined
  const simulation = view?.kind === 'simulation' ? view.snapshot : undefined
  const replay = view?.kind === 'replay' ? view : undefined
  const live = stream.snapshot
  const playable = review ?? (live?.trade_date === beijingDate.format(marketNow()) ? live : undefined)
  const time = replay?.times[frame]
  const { rules } = funds
  const analysis = useMemo(() => replay && (replay.etfs.rules === rules ? replay.etfs : analyzeEtfs(rules, replay.etfs.data)),
    [replay, rules])
  const playback = useMemo(() => replay && analysis && time ? {
    snapshot: replaySnapshot(replay.source, time),
    etfs: etfOverlay(analysis.bySymbol.values(), time),
  } : undefined, [replay, time, analysis])
  const frozen = simulation ?? playback?.snapshot
  const displayed = pause?.stream ?? stream
  const snapshot = frozen ?? review ?? displayed.snapshot

  function simulate(snapshot: SimulatedMarket) {
    setView({ kind: 'simulation', snapshot })
  }

  return {
    snapshot, simulation, simulate, replay, frame, seek,
    connection: displayed.connection,
    pausedAt: frozen ? Date.parse(frozen.generated_at) : pause?.at,
    etfs: playback?.etfs ?? pause?.etfs ?? funds,
    exit: () => setView(undefined),
    togglePause: () => setView(pause ? undefined : { kind: 'paused', at: marketNow(), stream, etfs: funds }),
    startSimulation: review || frozen ? undefined : () => simulate(createSimulation(beijingDate.format(marketNow()), live)),
    startReplay: !frozen && playable && canReplay(playable) ? () => {
      seek(0)
      setView({ kind: 'replay', source: review ?? { ...playable, stocks: replayStocks(playable) },
        times: replayTimes(playable), etfs: review ? analyzeEtfs(rules, {}) : funds })
    } : undefined,
  }
}
