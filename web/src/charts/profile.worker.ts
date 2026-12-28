import { parseProfile } from './profile-data'

self.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
  const days = parseProfile(data)
  self.postMessage(days, { transfer: days.flatMap(day => [day.totals.buffer, day.trades.buffer]) })
}
