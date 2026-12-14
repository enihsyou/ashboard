/* global document, window, MouseEvent */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Use the project Node runtime for Vite's native modules, outside Ego's runtime.
async function showAlert(page, node) {
  const item = await page.evaluate(async () => {
    const snapshot = await (await fetch('/api/snapshot')).json()
    return snapshot.anomalies.items.find(row => row.kind === 'stock' && row.name && row.quote?.change_pct != null)
  })
  if (!item) throw new Error('没有带报价的真实个股异动，无法生成报警预览')
  const renderer = fileURLToPath(new URL('./render-alert.mjs', import.meta.url))
  const html = execFileSync(node, [renderer], { input: JSON.stringify(item), encoding: 'utf8' })
  await page.evaluate(markup => {
    document.querySelector('.alert-stack').outerHTML = markup
  }, html)
}

// Keep example stocks, preferences and cache writes local to this document.
function setPreferences({ layout, theme, settings }) {
  if (window !== window.top) return
  const values = new Map([['ashboard:layout', layout], ['ashboard:theme', theme]])
  if (settings) values.set('ashboard:watchlist', JSON.stringify([
    { symbol: 'sh600519', name: '贵州茅台' }, { symbol: 'sz000001', name: '平安银行' },
  ]))
  Storage.prototype.getItem = key => values.get(key) ?? null
  Storage.prototype.setItem = (key, value) => values.set(key, String(value))
  Storage.prototype.removeItem = key => values.delete(key)
}

export async function capture(page, url, output, node) {
  const images = new Map()
  await page.cdp('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })

  async function open(layout, theme, width, height, settings = false) {
    console.log('Loading dashboard:', layout, theme, width, height)
    await page.cdp('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 2, mobile: false,
    })
    const { identifier } = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `(${setPreferences})(${JSON.stringify({ layout, theme, settings })})`,
    })
    await page.goto(url)
    await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier })
    // SSE never becomes idle. Wait for visible charts, excluding lazy rows below the fold.
    await page.waitForFunction(() => {
      const list = document.querySelector('.anomaly-list')
      if (!list || !document.querySelector('.turnover-comparison')) return false
      if (!document.querySelector('.panel-main-index .charts-series') ||
          !document.querySelector('.funding-panel .charts-series') ||
          !document.querySelector('.turnover-panel .charts-series')) return false
      const bottom = list.getBoundingClientRect().bottom
      return [...document.querySelectorAll('.dashboard-card')].every(card => card.querySelector('svg')) &&
        [...document.querySelectorAll('.anomaly-chart, .rank-row, .index-tile')].every(el =>
          el.getBoundingClientRect().top >= bottom || el.querySelector('.charts-series'))
    }, undefined, { timeout: 60000 })
  }

  async function save(name, selector, padding = 0, last) {
    const clip = await page.evaluate(async ({ selector, padding, last }) => {
      await document.fonts.ready
      const box = document.querySelector(selector).getBoundingClientRect()
      const x = Math.max(0, Math.floor(box.left) - padding)
      const y = Math.max(0, Math.floor(box.top) - padding)
      const bottom = last ? document.querySelector(last).getBoundingClientRect().bottom : box.bottom
      return { x, y, width: Math.min(window.innerWidth, Math.ceil(box.right) + padding) - x,
        height: Math.min(window.innerHeight, Math.ceil(bottom) + padding) - y, scale: 1 }
    }, { selector, padding, last })
    const { data } = await page.cdp('Page.captureScreenshot', {
      format: 'webp', quality: 100, captureBeyondViewport: true, clip,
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

  await open('tv', 'light', 1920, 460)
  await save('tv', 'html')
  await open('auto', 'dark', 1366, 768)
  await page.waitForSelector('button.breadth-summary')
  await page.evaluate(() => {
    document.querySelector('.carousel-segments button[aria-label^="韩国 KOSPI"]').click()
    for (const panel of ['.funding-panel', '.turnover-panel']) {
      document.querySelector(panel + ' .charts-plot').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    }
    document.querySelector('.breadth-summary').click()
  })
  await page.waitForFunction(() =>
    document.querySelector('.carousel-slide h2')?.textContent.includes('KOSPI') &&
    !!document.querySelector('.carousel-chart .charts-series') &&
    !!document.querySelector('.charts-distribution-legend') &&
    document.querySelectorAll('.funding-panel .charts-series').length === 5 &&
    document.querySelectorAll('.turnover-panel .charts-series').length === 2)
  await showAlert(page, node)
  await save('desktop', 'html')

  await open('auto', 'light', 1440, 1000, true)
  // The rewind icon only shows while a real pointer is over the clock card.
  const gear = await page.evaluate(() => {
    const box = document.querySelector('.clock-settings').getBoundingClientRect()
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
  })
  await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: gear.x, y: gear.y })
  await page.evaluate(() => document.querySelector('.clock-settings').click())
  await page.waitForSelector('.clock-options[data-open="true"]')
  await save('menu', '.market-clock', 8, '.clock-options')
  await page.evaluate(() => document.querySelector('.clock-actions button').click())
  await page.waitForSelector('.alert-plot-area svg[aria-label="分时报警预览"]')
  await save('alerts', '.alert-dialog', 20)
  await page.evaluate(() => document.querySelector('.alert-close').click())
  await page.waitForSelector('.alert-dialog', { state: 'hidden' })
  await page.evaluate(() => document.querySelector('.watchlist-toggle').click())
  await page.waitForSelector('.watchlist-popover[data-open="true"]')
  await save('watchlist', '.watchlist-popover', 8)
  await page.evaluate(() => document.querySelector('.anomaly-filter').click())
  await page.waitForSelector('.anomaly-options')
  await save('types-preview', '.alert-dialog', 14, '.anomaly-options')

  mkdirSync(output, { recursive: true })
  for (const [name, image] of images) {
    writeFileSync(join(output, `dashboard-${name}.webp`), image)
  }
}
