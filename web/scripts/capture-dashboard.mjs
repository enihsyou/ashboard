import { scenes } from './dashboard-scenes.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 为单次截图创建独立的内存存储，示例自选、偏好和缓存写入只对当前文档生效。 */
export function screenshotStorage({ layout, theme, watchlist }) {
  const version = 5
  const config = {
    version,
    layout,
    theme,
    speech: { voice: false, speed: 1.2 },
    watchlist: watchlist
      ? [
          { symbol: 'sh600519', name: '贵州茅台', kind: 'stock' },
          { symbol: 'sz000001', name: '平安银行', kind: 'stock' },
        ]
      : [],
  }
  const values = new Map([[`ashboard:config:v${version}`, JSON.stringify(config)]])
  return {
    get length() {
      return values.size
    },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  }
}

/** 逐场景打开看板并验证两倍尺寸的无损 WebP，全部截图成功后再写入输出目录。 */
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
    const settings = JSON.stringify({ layout, theme, watchlist })
    const { identifier } = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `if (window === window.top) Object.defineProperty(window, 'localStorage', { value: (${screenshotStorage})(${settings}) })`,
    })
    try {
      await page.goto(url)
    } finally {
      await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier })
    }
    await page.waitForSelector('.dashboard-frame')
    await page.evaluate(
      ({ layout, theme }) => {
        const root = document.documentElement
        if (
          root.dataset.theme !== theme ||
          getComputedStyle(root).colorScheme !== theme ||
          document.querySelector('.dashboard-frame').dataset.layout !== layout
        ) {
          throw new Error(`截图偏好未生效，请检查看板配置版本（${theme} / ${layout}）`)
        }
      },
      { layout, theme },
    )
  }

  async function save(name, { target = 'html', padding = 0, bottom, include }) {
    const clip = await page.evaluate(
      async ({ target, padding, bottom, include }) => {
        // fonts.ready also resolves after a failed download or a missing stylesheet.
        await document.fonts.ready
        const family = 'MiSans VF'
        const primary = getComputedStyle(document.documentElement).fontFamily.split(',')[0].replaceAll(/['"]/g, '')
        const faces = [...document.fonts].filter(face => face.family.replaceAll(/['"]/g, '') === family)
        if (primary !== family || !faces.some(face => face.status === 'loaded') || faces.some(face => face.status === 'error')) {
          throw new Error('MiSans VF 未正确加载，请检查网页字体样式表和 WOFF2 分包')
        }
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
