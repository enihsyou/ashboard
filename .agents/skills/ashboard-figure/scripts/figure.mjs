import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { register } from 'tsx/esm/api'
import { preload, shape } from './misans.mjs'

const web = new URL('../../../../web/', import.meta.url)
const requireWeb = createRequire(new URL('package.json', web))
const { Resvg } = requireWeb('@resvg/resvg-js')
export const { createElement: h, act } = requireWeb('react')
export const source = path => import(new URL('src/' + path, web))

function chartText(node) {
  return shape(
    node.textContent,
    window.getComputedStyle(node),
    node.getAttribute('text-anchor') ?? 'start',
    node.getAttribute('dominant-baseline') === 'central',
  )
}

function installMeasurements(width, height) {
  window.SVGElement.prototype.getBBox = function () {
    return chartText(this).box
  }
  window.SVGElement.prototype.getComputedTextLength = function () {
    return this.getBBox().width
  }
  // The component measures probes after attaching them to the actual chart.
  globalThis.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback
    }
    observe(target) {
      queueMicrotask(() => {
        if (!target.isConnected) return
        const contentRect = target.localName === 'text' ? target.getBBox() : { width, height }
        this.callback([{ target, contentRect }])
      })
    }
    disconnect() {}
  }
}

const paint = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'opacity']
function outline(node, style) {
  const x = node.getAttribute('x') ?? 0
  const y = node.getAttribute('y') ?? 0
  const move = style.transform === 'none' ? '' : style.transform.replaceAll('px', '')
  const { paths } = chartText(node)
  const ink = style.fill === 'currentcolor' ? style.color : style.fill
  // Paint the halo behind all glyphs so adjacent strokes never cover the label.
  const halo = style.stroke === 'none' ? '' : `<g fill="none" stroke="${style.stroke}" stroke-linejoin="round">${paths}</g>`
  return `<g transform="${move} translate(${x} ${y})">${halo}<g fill="${ink}">${paths}</g></g>`
}

async function freeze(svg, token) {
  await preload(svg.textContent)
  const clone = svg.cloneNode(true)
  const copies = clone.querySelectorAll('*')
  svg.querySelectorAll('*').forEach((node, index) => {
    const copy = copies[index]
    const style = window.getComputedStyle(node)
    if (node.localName === 'text') {
      copy.outerHTML = outline(node, style)
      return
    }
    if (node.localName === 'g') return
    copy.removeAttribute('style')
    for (const key of paint) {
      // jsdom omits SVG presentation attributes from computed style.
      const value = node.getAttribute(key) ?? style.getPropertyValue(key)
      const resolved = value.replace(/var\(--([\w-]+)\)/g, (_, name) => token(name)).replaceAll('currentcolor', style.color)
      if (resolved) copy.setAttribute(key, resolved)
    }
  })
  return clone.innerHTML
}

export async function figure({ theme, width, height, characters = '' }) {
  if (!['light', 'dark'].includes(theme)) throw new Error('主题可选 light 或 dark')
  const style = ['styles/theme.css', 'charts/charts.css']
    .map(file => readFileSync(new URL('src/' + file, web), 'utf8'))
    .join('\n')
    .replace(/light-dark\(([^,]+),\s*([^)]+)\)/g, theme === 'light' ? '$1' : '$2')
  const { window } = new JSDOM(`<html data-theme="${theme}"><style>${style}</style><body><main></main></body></html>`, {
    url: 'https://ashboard.invalid/',
  })
  Object.assign(globalThis, { window, document: window.document, AbortController: window.AbortController, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'localStorage', { value: window.localStorage, configurable: true })
  const css = window.getComputedStyle(document.documentElement)
  if (!css.fontFamily.includes('MiSans VF')) throw new Error('请核对项目字体')
  function token(name) {
    const value = css.getPropertyValue('--' + name).trim()
    if (!value) throw new Error(`缺少主题变量 --${name}`)
    return value
  }
  await preload('0123456789:.,+-% —万亿手元' + characters)
  installMeasurements(width, height)
  register({ tsconfig: fileURLToPath(new URL('tsconfig.json', web)) })
  const { setMarketMeta } = await source('market/market-meta.ts')
  const meta =
    process.env.ASHBOARD_TEST_META ??
    execFileSync('uv', ['run', '--locked', 'python', '-c', 'from ashboard.api.charts import meta; print(meta().model_dump_json())'], {
      cwd: new URL('../', web),
      encoding: 'utf8',
    })
  setMarketMeta(JSON.parse(meta))
  const root = requireWeb('react-dom/client').createRoot(document.querySelector('main'))
  const cards = []
  const inset = parseFloat(token('space-lg'))
  const gap = parseFloat(token('space-xl'))
  const titleSize = parseFloat(token('font-label'))
  const top = inset * 2 + titleSize
  const cardWidth = width + inset * 2
  const cardHeight = height + top + inset
  return {
    async render(element) {
      await act(async () => root.render(element))
    },
    async capture(title, selector = '.charts-svg') {
      const svg = document.querySelector(selector)
      if (!svg) throw new Error(`未找到图表 ${selector}`)
      await preload(title)
      const label = shape(title, { fontSize: titleSize, fontWeight: 500, fontFeatureSettings: 'normal' })
      if (label.box.width > width) throw new Error('标题超过绘图区宽度')
      const plot = await freeze(svg, token)
      cards.push(`<g transform="translate(${gap + cards.length * (cardWidth + gap)} ${gap})">
        <rect width="${cardWidth}" height="${cardHeight}" rx="${parseFloat(token('radius-card'))}" fill="${token('surface')}"/>
        <g transform="translate(${inset} ${inset + titleSize})" fill="${token('ink')}">${label.paths}</g>
        <g transform="translate(${inset} ${top})">${plot}</g></g>`)
    },
    async save(path) {
      await act(async () => root.unmount())
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${gap + cards.length * (cardWidth + gap)}" height="${cardHeight + 2 * gap}">
        <rect width="100%" height="100%" fill="${token('page')}"/>${cards.join('')}</svg>`
      window.close()
      if (!cards.length || /NaN|undefined|var\(|<text\b/.test(svg)) throw new Error('请检查图表、字体和主题变量')
      mkdirSync(dirname(path), { recursive: true })
      const png = new Resvg(svg, { font: { loadSystemFonts: false }, fitTo: { mode: 'zoom', value: 2 } }).render()
      writeFileSync(path, png.asPng())
      console.log(`${path} · ${png.width} × ${png.height} · MiSans VF · ${theme}`)
    },
  }
}
