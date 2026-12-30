let sample: { server: number; received: number; deviceOffset: number } | undefined

/** 用 SSE 时钟事件的 Unix 毫秒时间戳校时。快照可能已过时，不能用来校时。 */
export function syncMarketTime(server: number) {
  sample = { server, received: performance.now(), deviceOffset: Date.now() - server }
}

/** 取当前 Unix 毫秒时间戳。首次校时前用设备时间，之后按单调时钟推算。 */
export function marketNow() {
  return sample ? sample.server + Math.floor(performance.now() - sample.received) : Date.now()
}

export function clockSample() {
  return sample
}

export const minutesPerDay = 24 * 60

/** 把北京时间零点起的整分钟格式化为 HH:mm，跨日时循环到当天。 */
export function beijingTime(minute: number): string {
  const withinDay = ((minute % minutesPerDay) + minutesPerDay) % minutesPerDay
  const hours = String(Math.floor(withinDay / 60)).padStart(2, '0')
  const minutes = String(withinDay % 60).padStart(2, '0')
  return `${hours}:${minutes}`
}
