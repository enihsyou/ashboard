import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

async function click(page, selector) {
  await page.waitForSelector(selector)
  await page.evaluate(target => document.querySelector(target).click(), selector)
}

async function watchlist(page) {
  await click(page, '.watchlist-toggle')
  await page.waitForSelector('.watchlist-popover[data-open="true"]')
}

async function hoverClock(page) {
  // The rewind icon is visible only while the pointer is over the clock.
  await page.waitForSelector('.clock-settings')
  const point = await page.evaluate(() => {
    const box = document.querySelector('.clock-settings').getBoundingClientRect()
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
  })
  await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
}

async function menu(page) {
  await hoverClock(page)
  await click(page, '.clock-settings')
  await page.waitForSelector('.clock-options[data-open="true"]')
}

// Use the project Node runtime for Vite's native modules, outside Ego's runtime.
async function showAlert(page, node) {
  const item = await page.evaluate(async () => {
    const snapshot = await new Promise((resolve, reject) => {
      const stream = new EventSource('/api/events')
      stream.addEventListener('snapshot', event => {
        stream.close()
        resolve(JSON.parse(event.data))
      })
      stream.onerror = () => {
        stream.close()
        reject(new Error('无法读取行情快照'))
      }
    })
    const event = snapshot.anomalies.items.find(row => row.kind === 'stock' && row.name && snapshot.stocks[row.symbol]?.change_pct != null)
    return event && { event, changePct: snapshot.stocks[event.symbol].change_pct }
  })
  if (!item) throw new Error('没有带报价的真实个股异动，无法生成报警预览')
  const renderer = fileURLToPath(new URL('./render-alert.mjs', import.meta.url))
  const html = execFileSync(node, [renderer], { input: JSON.stringify(item), encoding: 'utf8' })
  await page.evaluate(markup => {
    document.querySelector('.alert-stack').outerHTML = markup
  }, html)
}

async function openAlerts(page) {
  await menu(page)
  await click(page, '.clock-actions button')
  await page.waitForSelector('.alert-dialog .alert-scopes')
  await page.evaluate(() => {
    const scopes = document.querySelectorAll('.alert-dialog header .alert-scopes button')
    const index = [...scopes].find(button => button.textContent === '指数')
    index.focus()
    index.click()
  })
}

async function selectedCandle(page) {
  // The dialog mounts before its resize observer scrolls to the selected date.
  await page.waitForFunction(() => {
    const day = document.querySelector('.candle-days button[aria-pressed="true"]')
    if (!day) return false
    const plot = day.parentElement.getBoundingClientRect()
    const candle = day.getBoundingClientRect()
    return candle.width > 0 && candle.left >= plot.left - 1 && candle.right <= plot.right + 1
  })
}

async function reviewChoices(page) {
  await hoverClock(page)
  await click(page, '.review-trigger')
}

async function reviewCalendar(page) {
  await click(page, '.review-choices button[aria-haspopup="dialog"]')
  await selectedCandle(page)
}

async function startReplay(page) {
  await page.waitForSelector('.index-switch .charts-series')
  await reviewChoices(page)
  const replay = '.review-choices button:not([aria-haspopup])'
  await page.waitForSelector(replay)
  // Before the open and on holidays the live snapshot can belong to a prior day.
  if (await page.evaluate(selector => document.querySelector(selector).disabled, replay)) {
    await reviewCalendar(page)
    await click(page, '.review-dialog .candle-days button[aria-pressed="true"]')
    await page.waitForSelector('.review-date')
    console.log('历史分时回放', await page.evaluate(() => document.querySelector('.review-date').dateTime))
    await reviewChoices(page)
  }
  await click(page, replay + ':enabled')
  await page.waitForSelector('.replay-controls input')
}

async function overview(page) {
  // SSE never becomes idle. Wait for visible charts, excluding lazy rows below the fold.
  await page.waitForFunction(
    () => {
      const list = document.querySelector('.anomaly-list')
      if (!list || !document.querySelector('.turnover-panel .charts-plot[role="button"]')) return false
      if (
        !document.querySelector('.panel-main-index .charts-series') ||
        !document.querySelector('.funding-panel .charts-series') ||
        !document.querySelector('.turnover-panel .charts-series')
      )
        return false
      const bottom = list.getBoundingClientRect().bottom
      return (
        [...document.querySelectorAll('.dashboard-card')].every(card => card.querySelector('svg')) &&
        [...document.querySelectorAll('.anomaly-chart, .rank-row, .index-tile')].every(
          el => el.getBoundingClientRect().top >= bottom || el.querySelector('.charts-series'),
        )
      )
    },
    undefined,
    { timeout: 60000 },
  )
}

async function desktop(page, node) {
  await overview(page)
  await page.waitForSelector('button.breadth-summary')
  await page.evaluate(() => {
    document.querySelector('.carousel-segments button[aria-label^="韩国 KOSPI"]').click()
    for (const panel of ['.funding-panel', '.turnover-panel']) {
      document.querySelector(panel + ' .charts-plot').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    }
    document.querySelector('.breadth-summary').click()
  })
  await page.waitForFunction(
    () =>
      document.querySelector('.carousel-slide h2')?.textContent.includes('KOSPI') &&
      !!document.querySelector('.carousel-chart .charts-series') &&
      !!document.querySelector('.charts-distribution-legend') &&
      !!document.querySelector('.funding-panel .charts-plot[aria-label*="隐藏各档订单"] .charts-series') &&
      !!document.querySelector('.turnover-panel [data-line="dashed"] .charts-series'),
  )
  await showAlert(page, node)
}

// Each scene starts in a fresh document. Wait only for data visible in its crop.
export const scenes = {
  tv: { readme: true, layout: 'tv', width: 1920, height: 460, prepare: overview },
  desktop: { readme: true, theme: 'dark', width: 1366, height: 768, prepare: desktop },
  menu: { target: '.market-clock', include: '.clock-options', padding: 8, prepare: menu },
  alerts: {
    target: '.alert-dialog',
    padding: 20,
    watchlist: true,
    async prepare(page) {
      await openAlerts(page)
      await page.waitForSelector('.alert-target select:has(option[value="sh000001"]:checked)')
      await page.waitForSelector('.alert-plot-area svg[aria-label="分时报警预览"] path')
    },
  },
  watchlist: { target: '.watchlist-popover', padding: 8, watchlist: true, prepare: watchlist },
  'types-preview': {
    target: '.alert-dialog',
    bottom: '.anomaly-options',
    padding: 14,
    async prepare(page) {
      await watchlist(page)
      await click(page, '.anomaly-filter')
      await click(page, '.anomaly-group summary')
      await page.waitForSelector('.anomaly-group[open] .anomaly-options')
    },
  },
  stock: {
    target: '.security-chart',
    padding: 16,
    watchlist: true,
    async prepare(page) {
      await watchlist(page)
      await click(page, '.watchlist-selected .security-name')
      await click(page, '.security-resize')
      await click(page, '.candle-indicators button[aria-pressed="false"]')
      await page.waitForFunction(() => !!document.querySelector('.candle-lines .BBI path'))
      await selectedCandle(page)
    },
  },
  review: {
    target: '.review-dialog',
    padding: 14,
    async prepare(page) {
      await reviewChoices(page)
      await reviewCalendar(page)
    },
  },
  replay: {
    target: '.header-dock',
    bottom: '.index-tile',
    padding: 6,
    async prepare(page) {
      await startReplay(page)
      await page.evaluate(() => {
        const slider = document.querySelector('.replay-controls input')
        // Use the native setter so React sees the seek and pauses playback.
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(slider, Math.round(Number(slider.max) * 0.6))
        slider.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await page.waitForSelector('.replay-controls [aria-label="继续回放"]')
      await page.waitForSelector('.index-tile .charts-series')
    },
  },
  breadth: {
    target: '.breadth-panel',
    padding: 6,
    async prepare(page) {
      await click(page, 'button.breadth-summary')
      await page.waitForSelector('.charts-distribution-legend')
    },
  },
  turnover: {
    readme: true,
    width: 1536,
    height: 1260,
    target: '.turnover-panel',
    include: '.charts-tip',
    bottom: '.charts-tip',
    async prepare(page) {
      await page.waitForSelector('.turnover-panel .charts-plot[role="button"]')
      await page.evaluate(() => {
        const plot = document.querySelector('.turnover-panel .charts-plot')
        plot.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      })
      await page.waitForSelector('.turnover-panel [data-line="dashed"] .charts-series')
      const selector = '.turnover-panel svg[data-bands] > rect[fill="var(--amber)"]'
      await page.waitForSelector(selector, { timeout: 60000 }).catch(() => {
        throw new Error('未找到宽基 ETF 放量区间，请检查当日行情和 ETF 数据，或单独截取 tv desktop')
      })
      await page.evaluate(selector => {
        const plot = document.querySelector('.turnover-panel .charts-plot')
        // Pick the first minute of the widest highlighted interval.
        const bands = [...document.querySelectorAll(selector)].map(el => el.getBoundingClientRect())
        const band = bands.sort((a, b) => b.width - a.width)[0]
        plot.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            clientX: band.left + 1,
            // Pin below the lines so the detail and both days remain visible.
            clientY: plot.getBoundingClientRect().bottom - 1,
          }),
        )
      }, selector)
      await page.waitForSelector('.charts-tip[data-interactive="true"] .etf-detail .charts-series')
    },
  },
}
