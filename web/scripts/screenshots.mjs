/* global createTaskSpace, document, window */
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const url = new URL(process.argv[2] ?? 'http://localhost:5173/')
if (!['http:', 'https:'].includes(url.protocol) || process.argv.length > 3) {
  throw new Error('Usage: pnpm --dir web screenshots [http(s)://host:port/]')
}
const output = fileURLToPath(new URL('../../docs/', import.meta.url))
const space = 'ashboard previews ' + Date.now()

// Ego executes each round in its own Node process, outside the project directory.
function run(input) {
  execFileSync('ego-browser', ['nodejs'], { input, stdio: ['pipe', 'inherit', 'inherit'] })
}

run(`await (${capture})(${JSON.stringify({ space, url: url.href, output })})`)
run(`const task = await useTaskSpace(${JSON.stringify(space)}); await task.finish({ keep: [] })`)

async function capture({ space, url, output }) {
  const { writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const task = await createTaskSpace(space)
  const page = task.page('p1')
  const images = []

  // Keep theme and layout local to this document, even on a shared browser profile.
  function setPreferences({ layout, theme }) {
    if (window !== window.top) return
    const values = new Map([['ashboard:layout', layout], ['ashboard:theme', theme]])
    const { getItem, setItem } = Storage.prototype
    Storage.prototype.getItem = function (key) {
      return values.get(key) ?? getItem.call(this, key)
    }
    Storage.prototype.setItem = function (key, value) {
      if (!values.has(key)) setItem.call(this, key, value)
    }
  }

  await page.cdp('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })

  for (const [name, layout, theme, width, height] of [
    ['tv', 'tv', 'light', 1920, 460],
    ['desktop', 'auto', 'dark', 1366, 768],
  ]) {
    await page.cdp('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 2, mobile: false,
    })
    const { identifier } = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `(${setPreferences})(${JSON.stringify({ layout, theme })})`,
    })
    await page.goto(url)
    await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier })
    // SSE never becomes idle. Check the charts, including only visible lazy-loaded rows.
    await page.waitForFunction(() => {
      const list = document.querySelector('.anomaly-list')
      if (!list || !document.querySelector('.turnover-comparison')) return false
      if (!document.querySelector('.panel-shanghai .charts-series')) return false
      const bottom = list.getBoundingClientRect().bottom
      return [...document.querySelectorAll('.dashboard-card')].every(card => card.querySelector('svg')) &&
        [...document.querySelectorAll('.anomaly-chart, .rank-row, .index-tile')].every(el =>
          el.getBoundingClientRect().top >= bottom || el.querySelector('.charts-series'))
    }, undefined, { timeout: 60000 })
    await page.evaluate(async () => { await document.fonts.ready })
    // Ego's screenshot helper outputs CSS pixels. CDP preserves the 2x backing image.
    const { data } = await page.cdp('Page.captureScreenshot', {
      format: 'webp', quality: 100, captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height, scale: 1 },
    })
    const webp = Buffer.from(data, 'base64')
    // VP8L stores width − 1 and height − 1 in two consecutive 14-bit fields.
    const chunk = webp.indexOf('VP8L') // An ICC color profile can precede the image.
    if (chunk < 0) throw new Error(`Expected lossless WebP: ${name}`)
    const size = webp.readUInt32LE(chunk + 9)
    if ((size & 0x3fff) + 1 !== width * 2 || ((size >>> 14) & 0x3fff) + 1 !== height * 2) {
      throw new Error(`Expected a 2x lossless WebP: ${name}`)
    }
    images.push([name, webp])
  }

  for (const [name, image] of images) {
    writeFileSync(join(output, `dashboard-${name}.webp`), image)
  }
}
