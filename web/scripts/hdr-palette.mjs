// BT.2100 PQ palette. Columns are multiples of SDR white, rows follow hdr.css.
import { writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'

function uint32(value) {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(value)
  return bytes
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data])
  return Buffer.concat([uint32(data.length), body, uint32(crc32(body))])
}

function pq(nits) {
  const y = (nits / 10000) ** (2610 / 16384)
  return Math.round(65535 * ((3424 / 4096 + 2413 / 128 * y) / (1 + 2392 / 128 * y)) ** (2523 / 32))
}

const rows = []
for (const hex of ['ff777e', '56cd98', 'ffb842', '94bafa']) {
  const [r, g, b] = [...Buffer.from(hex, 'hex')].map(byte => ((byte / 255 + .055) / 1.055) ** 2.4)
  // Linear sRGB to Rec.2020.
  const rgb = [.627404*r + .329283*g + .043313*b, .069097*r + .91954*g + .011363*b, .016391*r + .088013*g + .895596*b]
  const row = Buffer.alloc(1 + 64 * 6)
  for (let x = 0; x < 64; x++) {
    const white = 203 * (1 + Math.floor(x / 8))
    rgb.forEach((value, i) => row.writeUInt16BE(pq(value * white), 1 + x * 6 + i * 2))
  }
  for (let i = 0; i < 8; i++) rows.push(row)
}
writeFileSync(new URL('../src/styles/hdr.png', import.meta.url), Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  chunk('IHDR', Buffer.concat([uint32(64), uint32(32), Buffer.from([16, 2, 0, 0, 0])])),
  chunk('cICP', Buffer.from([9, 16, 0, 1])),
  chunk('IDAT', deflateSync(Buffer.concat(rows))),
  chunk('IEND', Buffer.alloc(0)),
]))
