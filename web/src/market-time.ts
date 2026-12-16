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
