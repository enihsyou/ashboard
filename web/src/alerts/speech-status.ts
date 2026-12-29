import type { QuietReason } from './announcement-policy.ts'
import type { AudioStatus } from './audio-player'

export type SpeechStatus = AudioStatus | QuietReason

// 浏览器历史的原有存储值保持不变。界面改名只覆盖 statusViews 中的 text。
export const storedStatuses = {
  opening: '开盘静默', small: '幅度过小', merged: '合并播报',
  started: '已播报', duplicate: '同标的已排队', cancelled: '手动取消', replaced: '新异动替换',
  stopped: '语音已关闭', disposed: '页面已关闭', blocked: '浏览器拦截', request: '语音请求失败',
  service: '语音服务异常', empty: '音频为空', playback: '音频播放失败',
} as const satisfies Record<SpeechStatus, string>

const statusViews: Partial<Record<SpeechStatus, { tone?: 'error' | 'warning' | 'success'; text?: string }>> = {
  started: { tone: 'success' },
  duplicate: { tone: 'warning', text: '跳过播报（同标的语音未播完）' },
  blocked: { tone: 'warning' },
  disposed: { tone: 'warning' },
  replaced: { tone: 'warning' },
  request: { tone: 'error' },
  service: { tone: 'error' },
  empty: { tone: 'error' },
  playback: { tone: 'error' },
}

export function speechStatusView(status?: SpeechStatus) {
  if (!status) return { tone: undefined, text: '未记录结果' }
  const view = statusViews[status]
  return { tone: view?.tone, text: view?.text ?? storedStatuses[status] }
}
