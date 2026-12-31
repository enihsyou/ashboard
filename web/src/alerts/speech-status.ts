import type { QuietReason } from './announcement-policy.ts'
import type { AudioStatus } from './audio-player'

export type SpeechStatus = AudioStatus | QuietReason | 'accelerated'
type StatusView = { text: string; tone?: 'error' | 'warning' | 'success' }

const statusViews: Record<SpeechStatus, StatusView> = {
  opening: { text: '开盘静默' },
  accelerated: { text: '模拟加速静默' },
  small: { text: '幅度过小' },
  merged: { text: '合并播报' },
  started: { text: '已播报', tone: 'success' },
  duplicate: { text: '跳过播报（同标的语音未播完）', tone: 'warning' },
  cancelled: { text: '手动取消' },
  replaced: { text: '新异动替换', tone: 'warning' },
  stopped: { text: '语音已关闭' },
  disposed: { text: '页面已关闭', tone: 'warning' },
  blocked: { text: '浏览器拦截', tone: 'warning' },
  request: { text: '语音请求失败', tone: 'error' },
  service: { text: '语音服务异常', tone: 'error' },
  empty: { text: '音频为空', tone: 'error' },
  playback: { text: '音频播放失败', tone: 'error' },
}

export function isSpeechStatus(value: unknown): value is SpeechStatus {
  return typeof value === 'string' && Object.hasOwn(statusViews, value)
}

export function speechStatusView(status?: SpeechStatus): StatusView {
  return status ? statusViews[status] : { text: '未记录结果' }
}
