import { recordAlertCount } from '../telemetry.ts'
import { AudioPlayer } from './audio-player.ts'
import { intradayMergeThreshold, speechLimit } from './alert-constants.ts'
import { fallbackAnomalyPriority, type AlertPriority } from './anomaly-types.ts'
import type { Detection, IntradayCandidate, MarketAnomalyNotice } from './alert-engine'
import type { Notice } from './alert-notice'
import { playbackLabels, recordAlerts, setSpeechStatus, type AlertEntry } from './alert-history.ts'
import { marketNow } from '../market/market-time.ts'

export function noticeSpeechKey(notice: Notice) {
  return notice.speechKey ?? notice.episode ?? notice.security?.symbol ?? notice.name
}

function mergedSpeech(leadName: string, count: number, label: string) {
  const full = leadName + `等${count}只${label}`
  const length = [...full].length
  if (length < speechLimit) return full + '！'
  if (length === speechLimit) return full
  return `${count}只标的${label}！`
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

function mergeableGroups<T extends Candidate>(items: T[]) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const group = groups.get(item.label)
    if (group) group.push(item)
    else groups.set(item.label, [item])
  }
  return [...groups.values()].filter(group => group.length >= intradayMergeThreshold)
}

function marketBatch(items: MarketAnomalyNotice[]) {
  const earliest = (group: MarketAnomalyNotice[]) => Math.min(...group.map(item => item.at))
  const groups = mergeableGroups(items)
  groups.sort((a, b) => a[0]!.priority - b[0]!.priority || b.length - a.length || earliest(a) - earliest(b))
  if (groups[0]) return groups[0].sort((a, b) => a.symbol.localeCompare(b.symbol))

  const first = items.reduce((best, item) =>
    item.priority < best.priority || (item.priority === best.priority && item.at < best.at) ? item : best)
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
  const [lead, ...others] = batch
  const { label, notice } = lead!
  if (!others.length) return [notice]
  const speech = mergedSpeech(notice.name, batch.length, label)
  const batchAt = Math.max(...batch.map(item => item.at))
  return [
    ...others.map(item => ({ ...item.notice, quiet: '合并播报' as const })),
    { ...notice, speech, speechKey: `${prefix}:${label}:${batchAt}` },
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

  unlock() { this.player.unlock() }
  dismiss(id: number) { this.player.dismiss(id) }
  dispose() {
    this.clear()
    this.player.dispose()
  }

  clear() {
    this.waiting = []
    this.marketWaiting = []
  }

  accept({ immediate, marketAnomalies = [], candidates }: Detection) {
    // The engine supplies all current candidates, including revisions and removals.
    this.waiting = candidates.toSorted((a, b) => a.dueAt - b.dueAt)
    if (marketAnomalies.length) this.marketWaiting.push(...marketAnomalies)
    if (!this.voice) return this.flush(immediate)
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

  publish(notices: Notice[], { record = true, audible = this.voice } = {}) {
    if (!notices.length) return
    const incoming = notices.map(notice => ({ ...notice, id: ++this.sequence }))
    this.output.notices(incoming)
    const at = marketNow()
    if (record) {
      recordAlertCount(incoming.length)
      this.history = recordAlerts(this.history, incoming, at, item => audible ? item.quiet : '语音已关闭')
      this.output.history(this.history)
    }
    if (!audible) return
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
    void this.player.play(id, speech, this.speed, notice.anomaly ? undefined : key, {
      onStatus: status => {
        if (!record) return
        this.history = setSpeechStatus(this.history, at, id, playbackLabels[status])
        this.output.history(this.history)
        // A duplicate did not occupy the open slot. Let the next candidate use it.
        if (status === 'duplicate') queueMicrotask(() => this.release())
      },
    }).then(error => {
      this.queued.delete(id)
      if (error) this.output.failure(id, error === 'blocked' ? '请轻点看板，启用后续语音播报' : '语音播报失败')
    })
  }
}
