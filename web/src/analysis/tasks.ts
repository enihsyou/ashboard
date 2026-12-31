import { simulationMode } from '../simulation/mode.ts'
import { mainlandClosed } from '../market/trading-time.ts'
import { marketNow } from '../market/market-time.ts'
import type { VolumeCandle, AnalysisRequest, AnalysisReportEntry, AnalysisState, AnalysisTask } from '../contract'
import { createStore, isObject } from '../storage.ts'
import { fetchApi, openApiStream } from '../telemetry.ts'

export const analysisDays = 20
export const analysisFetchCount = analysisDays + 1 // 盘中最后一根可能还没收盘。

/** 预览和分析截止日共用同一批已收盘日 K。 */
export function analysisCandles(rows: VolumeCandle[], now = marketNow()) {
  return rows.filter(row => mainlandClosed(row.date, now)).slice(-analysisDays)
}

// 模拟行情不发起研判，也不订阅外部分析任务。
export const analysisEnabled = !simulationMode
export const root = '/api/analysis'
export const horizons = ([1, 5, 10] as const).map(key => ({ key, title: String(key) }))
export const stages = {
  preparing: '正在准备行情',
  sending: '正在发送请求',
  waiting: '等待分析师领取',
  claimed: '已领取，等待报告',
  completed: '分析完成',
  failed: '分析失败',
  expired: '等待超时',
  cancelled: '已取消',
} satisfies Record<AnalysisState, string>

export function pending(task: AnalysisTask) {
  return ['preparing', 'sending', 'waiting', 'claimed'].includes(task.state)
}

export function initialTask(tasks: AnalysisTask[]) {
  return tasks.find(pending) ?? tasks[0]
}

export function filterReports(entries: AnalysisReportEntry[], names: Map<string, string>, query: string) {
  const term = query.trim().toLowerCase()
  if (!term) return entries
  return entries.filter(entry =>
    [entry.request.symbol, names.get(entry.request.symbol), entry.analyst, entry.title].some(value => value?.toLowerCase().includes(term)),
  )
}

/** 在页面可见时订阅分析中的标的。隐藏、断流或取消订阅时用无参数回调清除显示。 */
export function watchAnalyses(display: (symbols?: Set<string>) => void) {
  let stream: ReturnType<typeof openApiStream> | undefined
  function connect() {
    stream?.close()
    if (document.hidden) return display()
    stream = openApiStream(root + '/active/events', 'message')
    stream.onmessage = event => display(new Set(JSON.parse(event.data)))
    stream.onerror = () => display()
  }
  connect()
  document.addEventListener('visibilitychange', connect)
  return () => {
    document.removeEventListener('visibilitychange', connect)
    stream?.close()
    display()
  }
}

type Choice = Pick<AnalysisRequest, 'analyst_id' | 'horizon'>
export const preference = createStore<Choice>({
  key: 'ashboard:analysis',
  version: 1,
  fallback: { analyst_id: '', horizon: 5 },
  validate: (v): v is Choice => isObject(v) && typeof v.analyst_id === 'string' && horizons.some(h => h.key === v.horizon),
})

export async function change<T>(path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown, admin?: string): Promise<T> {
  const response = await fetchApi(root + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Ashboard': 'analysis',
      ...(admin && { Authorization: 'Bearer ' + admin }),
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const detail = (await response.json()).detail
    throw new Error(typeof detail === 'string' ? detail : '请求无效，请检查后重试')
  }
  return response.json()
}
