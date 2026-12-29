// A snapshot may be hours old. Only the SSE clock event anchors live time.
let sample: { server: number; received: number; deviceOffset: number } | undefined

export function syncMarketTime(server: number) {
  sample = { server, received: performance.now(), deviceOffset: Date.now() - server }
}

export function marketNow() {
  return sample ? sample.server + Math.floor(performance.now() - sample.received) : Date.now()
}

export function clockSample() {
  return sample
}

export const minutesPerDay = 24 * 60

export function beijingTime(minute: number): string {
  const withinDay = ((minute % minutesPerDay) + minutesPerDay) % minutesPerDay
  const hours = String(Math.floor(withinDay / 60)).padStart(2, '0')
  const minutes = String(withinDay % 60).padStart(2, '0')
  return `${hours}:${minutes}`
}
