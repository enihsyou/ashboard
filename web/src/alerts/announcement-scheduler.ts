import { recordAlertCount } from '../telemetry.ts'
import { ruleEvents } from './rule-events.ts'
import { AudioPlayer } from './audio-player.ts'
import { intradayMergeThreshold } from './alert-constants.ts'
import { fallbackAnomalyPriority, type AlertPriority } from './anomaly-types.ts'
import type { Detection, IntradayCandidate, MarketAnomalyNotice } from './alert-engine'
import { mergedSpeech, type Notice } from './alert-notice.ts'
import { recordAlerts, setSpeechStatus, type AlertEntry } from './alert-history.ts'
import { marketNow } from '../market/market-time.ts'
import { simulationMode } from '../simulation/mode.ts'

export function noticeSpeechKey(notice: Notice) {
  return notice.speechKey ?? notice.episode ?? notice.security?.symbol ?? notice.name
}

type Delivery = Notice & { id: number }
type Output = {
  notices: (items: Delivery[]) => void
  history: (entries: AlertEntry[]) => void
  failure: (id: number, message: string) => void
}

function noticePriority(notice: Notice, record: boolean): AlertPriority {
  if (!record || notice.episode) return 0
  return notice.priority ?? (notice.anomaly ? fallbackAnomalyPriority : 0)
}

type Candidate = MarketAnomalyNotice | IntradayCandidate

// 行情源以接口 label 标识异动，本地规则有独立的事件键。
function groupKey(item: Candidate) {
  return 'eventKey' in item ? item.eventKey : item.label
}

function mergeableGroups<T extends Candidate>(items: T[]) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = groupKey(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return [...groups.values()].filter(group => group.length >= intradayMergeThreshold)
}

function marketBatch(items: MarketAnomalyNotice[]) {
  const earliest = (group: MarketAnomalyNotice[]) => Math.min(...group.map(item => item.at))
  const groups = mergeableGroups(items)
  groups.sort((a, b) => a[0]!.priority - b[0]!.priority || b.length - a.length || earliest(a) - earliest(b))
  if (groups[0]) return groups[0].sort((a, b) => a.symbol.localeCompare(b.symbol))

  const first = items.reduce((best, item) =>
    item.priority < best.priority || (item.priority === best.priority && item.at < best.at) ? item : best,
  )
  return [first]
}

function intradayBatch(items: IntradayCandidate[]) {
  const macro = items.find(item => !item.notice.security)
  if (macro) return [macro]
  // Stable order breaks equal-size ties by the oldest due time.
  const [largest] = mergeableGroups(items).sort((a, b) => b.length - a.length)
  return largest ?? [items[0]!]
}

function batchNotices(batch: Candidate[], prefix: 'merged' | 'merged-anomaly'): Notice[] {
  const lead = batch[0]!
  const { notice } = lead
  if (batch.length === 1) return [notice]
  const label = 'eventKey' in lead ? ruleEvents[lead.eventKey].label : lead.label
  const speech = mergedSpeech(notice.name, batch.length, label)
  const batchAt = Math.max(...batch.map(item => item.at))
  return [
    ...batch.slice(1).map(item => ({ ...item.notice, quiet: 'merged' as const })),
    { ...notice, speech, speechKey: `${prefix}:${groupKey(lead)}:${batchAt}` },
  ]
}

export class AnnouncementScheduler {
  private waiting: IntradayCandidate[] = []
  private marketWaiting: MarketAnomalyNotice[] = []
  private queued = new Map<number, { anomalyKey?: string; grouped: boolean; priority: AlertPriority }>()
  private sequence = 0
  private voice = false
  private speed = 1
  private player = new AudioPlayer()
  private history: AlertEntry[]
  private output: Output

  constructor(history: AlertEntry[], output: Output) {
    this.history = history
    this.output = output
  }

  configure(voice: boolean, speed: number) {
    this.voice = voice
    this.speed = speed
    this.player.setSpeed(speed)
    this.player.setOnSlot(voice ? () => this.release() : undefined)
    if (!voice) {
      this.player.stop()
      this.flush([])
    }
  }

  unlock() {
    if (!simulationMode) this.player.unlock()
  }
  dismiss(id: number) {
    this.player.dismiss(id)
  }
  dispose() {
    this.clear()
    this.player.dispose()
  }

  clear() {
    this.waiting = []
    this.marketWaiting = []
  }

  /** 接收一轮检测结果。盘中候选必须传完整集合，后续修订和撤销会替换上一轮待播项。 */
  accept({ immediate, marketAnomalies = [], candidates }: Detection) {
    // The engine supplies all current candidates, including revisions and removals.
    this.waiting = candidates.toSorted((a, b) => a.dueAt - b.dueAt)
    if (marketAnomalies.length) this.marketWaiting.push(...marketAnomalies)
    if (!this.voice || simulationMode) return this.flush(immediate)
    this.publish(immediate.toSorted((a, b) => a.at - b.at).map(item => item.notice))
    this.release()
  }

  private flush(immediate: Detection['immediate']) {
    const events = [...immediate, ...this.marketWaiting, ...this.waiting]
    for (const candidate of this.waiting) candidate.settle()
    this.clear()
    this.publish(events.sort((a, b) => a.at - b.at).map(item => item.notice))
  }

  private release() {
    if (!this.voice || !this.player.canPrefetch) return
    if (this.marketWaiting.length) {
      const batch = marketBatch(this.marketWaiting)
      const settled = new Set(batch)
      this.marketWaiting = this.marketWaiting.filter(item => !settled.has(item))
      return this.publish(batchNotices(batch, 'merged-anomaly'))
    }
    if (!this.waiting.length) return
    const batch = intradayBatch(this.waiting)
    const settled = new Set(batch)
    this.waiting = this.waiting.filter(item => !settled.has(item))
    for (const item of batch) item.settle()
    batch.sort((a, b) => b.ratio - a.ratio)
    this.publish(batchNotices(batch, 'merged'))
  }

  private replaceBacklog(incomingPriority: AlertPriority) {
    const current = this.player.current
    if (current === undefined || !this.queued.get(current)?.grouped) return
    for (const [id, item] of this.queued) {
      if (id !== current && item.priority > 0 && item.priority >= incomingPriority) {
        this.player.dismiss(id, 'replaced')
      }
    }
  }

  /** 直接发布已确定的通知。是否记入历史和是否播报可以分别控制。 */
  publish(notices: Notice[], { record = true, audible = this.voice } = {}) {
    if (!notices.length) return
    const incoming = notices.map(notice => ({ ...notice, id: ++this.sequence }))
    this.output.notices(incoming)
    const at = marketNow()
    if (record) {
      recordAlertCount(incoming.length)
      this.history = recordAlerts(this.history, incoming, at, item => {
        if (!audible) return 'stopped'
        return item.quiet ?? (simulationMode ? 'simulation' : undefined)
      })
      this.output.history(this.history)
    }
    if (!audible || simulationMode) return
    const incomingAnomalies = incoming.filter(item => item.anomaly && !item.quiet)
    if (incomingAnomalies.length) {
      this.replaceBacklog(Math.min(...incomingAnomalies.map(item => noticePriority(item, record))) as AlertPriority)
    }
    for (const notice of incoming) {
      if (!notice.quiet) this.enqueue(notice, at, record)
    }
  }

  private enqueue(notice: Delivery, at: number, record: boolean) {
    if (record && notice.mergedEpisodes) this.player.mergePending(notice.mergedEpisodes)
    const { id, speech } = notice
    const key = record ? noticeSpeechKey(notice) : undefined
    const anomalyKey = notice.anomaly ? key : undefined
    const related = anomalyKey && [...this.queued.values()].find(item => item.anomalyKey === anomalyKey)
    if (related) related.grouped = true
    this.queued.set(id, { anomalyKey, grouped: !!related, priority: noticePriority(notice, record) })
    void this.player
      .play(id, speech, this.speed, notice.anomaly ? undefined : key, {
        onStatus: status => {
          if (!record) return
          this.history = setSpeechStatus(this.history, at, id, status)
          this.output.history(this.history)
          // A duplicate did not occupy the open slot. Let the next candidate use it.
          if (status === 'duplicate') queueMicrotask(() => this.release())
        },
      })
      .then(error => {
        this.queued.delete(id)
        if (error) this.output.failure(id, error === 'blocked' ? '请轻点看板，启用后续语音播报' : '语音播报失败')
      })
  }
}
