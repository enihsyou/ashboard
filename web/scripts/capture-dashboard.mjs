import { scenes } from './dashboard-scenes.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Keep example stocks, preferences and cache writes local to this document.
function setPreferences({ layout, theme, watchlist }) {
  if (window !== window.top) return
  const encode = data => JSON.stringify({ version: 1, data })
  const values = new Map([
    ['ashboard:layout', encode(layout)],
    ['ashboard:theme', encode(theme)],
  ])
  if (watchlist)
    values.set(
      'ashboard:watchlist',
      encode([
        { symbol: 'sh600519', name: '贵州茅台', kind: 'stock' },
        { symbol: 'sz000001', name: '平安银行', kind: 'stock' },
      ]),
    )
  Storage.prototype.getItem = key => values.get(key) ?? null
  Storage.prototype.setItem = (key, value) => values.set(key, String(value))
  Storage.prototype.removeItem = key => values.delete(key)
}

export async function capture(page, { url, output, node, names }) {
  const images = new Map()
  await page.cdp('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })

  async function open({ layout = 'auto', theme = 'light', width = 1440, height = 1000, watchlist = false }) {
    await page.cdp('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 2,
      mobile: false,
    })
    const { identifier } = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `(${setPreferences})(${JSON.stringify({ layout, theme, watchlist })})`,
    })
    await page.goto(url)
    await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier })
  }

  async function save(name, { target = 'html', padding = 0, bottom, include }) {
    const clip = await page.evaluate(
      async ({ target, padding, bottom, include }) => {
        await document.fonts.ready
        await new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)))
        const rect = selector => document.querySelector(selector).getBoundingClientRect()
        const box = rect(target)
        const extra = include ? rect(include) : box
        const x = Math.max(0, Math.floor(Math.min(box.left, extra.left)) - padding)
        const y = Math.max(0, Math.floor(Math.min(box.top, extra.top)) - padding)
        const right = Math.max(box.right, extra.right)
        const end = bottom ? rect(bottom).bottom : Math.max(box.bottom, extra.bottom)
        return {
          x,
          y,
          width: Math.min(window.innerWidth, Math.ceil(right) + padding) - x,
          height: Math.min(window.innerHeight, Math.ceil(end) + padding) - y,
          scale: 1,
        }
      },
      { target, padding, bottom, include },
    )
    // Capturing beyond the viewport resets horizontal scroll in the candle charts.
    const { data } = await page.cdp('Page.captureScreenshot', {
      format: 'webp',
      quality: 100,
      captureBeyondViewport: false,
      clip,
    })
    const webp = Buffer.from(data, 'base64')
    // VP8L stores width − 1 and height − 1 in consecutive 14-bit fields.
    const chunk = webp.indexOf('VP8L')
    if (chunk < 0) throw new Error(`Expected lossless WebP: ${name}`)
    const size = webp.readUInt32LE(chunk + 9)
    if ((size & 0x3fff) + 1 !== clip.width * 2 || ((size >>> 14) & 0x3fff) + 1 !== clip.height * 2) {
      throw new Error(`Expected a 2x lossless WebP: ${name}`)
    }
    images.set(name, webp)
    console.log(name, clip.width * 2, clip.height * 2)
  }

  for (const name of names) {
    const scene = scenes[name]
    console.log('Capturing', name)
    await open(scene)
    await scene.prepare?.(page, node)
    await save(name, scene)
  }

  mkdirSync(output, { recursive: true })
  for (const [name, image] of images) {
    writeFileSync(join(output, `dashboard-${name}.webp`), image)
  }
}
