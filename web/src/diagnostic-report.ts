import { getDiagnostics, screenRoute } from './diagnostics.ts'
import { clockSample } from './market-time.ts'
import { getPerformanceSample, performanceSummary, pipDrawingSummary } from './performance-sample.ts'

export function diagnosticReport(environment: Record<string, unknown>) {
  const sample = getPerformanceSample()
  const diagnostics = getDiagnostics()
  const lines = ['ashboard 诊断报告', new Date().toISOString()]
  if (sample) {
    const end = sample.end ?? performance.now()
    const seconds = (end - sample.start) / 1000
    const requests = [...sample.requests.values()].reduce((sum, row) => sum + row.count, 0)
    const messages = [...sample.streams.values()].reduce((sum, row) => sum + row.messages, 0)
    lines.push(`${sample.end == null ? '采样中' : '采样结束'} ${seconds.toFixed(1)} 秒 · 后台 ${(sample.hiddenMs / 1000).toFixed(1)} 秒`,
      `HTTP 结束 ${requests} 次 · SSE ${messages} 条`)
    lines.push(`节能 ${(sample.suspendedMs / 1000).toFixed(1)} 秒 · 画中画 ${(sample.pipMs / 1000).toFixed(1)} 秒 · 失焦 ${(sample.unfocusedMs / 1000).toFixed(1)} 秒`)
    lines.push(...performanceSummary(sample, end))
    const drawing = pipDrawingSummary(sample.pipDrawing)
    if (drawing) lines.push(drawing)
    if (!sample.slowEntry) lines.push('浏览器不支持慢帧或长任务采样')
    sample.end = end
    delete sample.observer
  } else lines.push('尚未采样')

  // Older lifetime counters may still contain screen identifiers.
  const requests: Record<string, number> = {}
  for (const [route, count] of Object.entries(diagnostics.lifetime.requests)) {
    const key = screenRoute(route)
    requests[key] = (requests[key] ?? 0) + count
  }
  lines.push(JSON.stringify({
    environment, clock: clockSample(), sample: sample && { ...sample, slow: sample.slowEntry ? sample.slow : null },
    ...diagnostics, lifetime: { ...diagnostics.lifetime, requests },
  }, (_, value) => value instanceof Map ? Object.fromEntries(value) : value, 2))
  return lines.join('\n')
}
