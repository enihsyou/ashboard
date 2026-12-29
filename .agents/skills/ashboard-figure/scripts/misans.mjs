import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { create } from 'fontkit'

const root = new URL('../../../../', import.meta.url)
const html = readFileSync(new URL('web/index.html', root), 'utf8')
const link = html.match(/href="([^"]+\/misans\/([^/]+)\/files\/[^"]*MiSansVF\.min\.css)"/)
if (!link) throw new Error('请核对 web/index.html 中的 MiSans VF 样式表')
const stylesheet = new URL(link[1])
const cache = new URL('.cache/ashboard-figure/' + link[2] + '/', root)

async function cached(url) {
  const path = new URL(url.pathname.split('/').at(-1), cache)
  if (existsSync(path)) return readFileSync(path)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`MiSans ${response.status} ${url}`)
  const data = Buffer.from(await response.arrayBuffer())
  mkdirSync(cache, { recursive: true })
  writeFileSync(path, data)
  return data
}

// Only request the unicode-range subsets used by this figure.
const css = (await cached(stylesheet)).toString()
const files = new Map()
for (const [, file, ranges] of css.matchAll(/url\('([^']+)'\)[^}]*?unicode-range:([^;}]+)/g)) {
  for (const range of ranges.split(',')) {
    const [start, end = start] = range
      .slice(2)
      .split('-')
      .map(code => parseInt(code, 16))
    for (let code = start; code <= end; code++) files.set(String.fromCodePoint(code), file)
  }
}

const fonts = new Map()
export async function preload(text) {
  const needed = new Set(
    [...text].map(char => {
      if (!files.has(char)) throw new Error(`MiSans VF 缺少字符「${char}」`)
      return files.get(char)
    }),
  )
  await Promise.all(
    [...needed]
      .filter(file => !fonts.has(file))
      .map(async file => {
        const font = create(await cached(new URL(file, stylesheet)))
        if (font.familyName !== 'MiSans VF') throw new Error(`字体不匹配 ${file}`)
        fonts.set(file, font)
      }),
  )
}

// Use the same shaped runs for the component's SVG measurements and the final outlines.
export function shape(text, style, anchor = 'start', central = false) {
  const size = parseFloat(style.fontSize)
  const features = ['tnum']
  if (style.fontFeatureSettings.includes('ss01')) features.push('ss01')
  const runs = []
  for (const char of text) {
    const font = fonts.get(files.get(char))
    if (!font) throw new Error(`请在渲染前用 preload 加载「${char}」`)
    if (runs.at(-1)?.font === font) runs.at(-1).text += char
    else runs.push({ font, text: char })
  }

  let width = 0
  let ascent = 0
  let descent = 0
  const paths = []
  for (const run of runs) {
    const font = run.font.getVariation({ wght: Number(style.fontWeight) })
    const scale = size / font.unitsPerEm
    ascent = Math.max(ascent, font.ascent * scale)
    descent = Math.max(descent, -font.descent * scale)
    const { glyphs, positions } = font.layout(run.text, features)
    glyphs.forEach((glyph, i) => {
      if (!glyph.id) throw new Error(`MiSans VF 缺字「${run.text}」`)
      const { xAdvance, xOffset, yOffset } = positions[i]
      const d = glyph.path.toSVG()
      const stroke = !style.stroke || style.stroke === 'none' ? '' : ` stroke-width="${parseFloat(style.strokeWidth) / scale}"`
      if (d)
        paths.push(
          `<path${stroke} transform="translate(${width + xOffset * scale} ${-yOffset * scale}) scale(${scale} ${-scale})" d="${d}"/>`,
        )
      width += xAdvance * scale
    })
  }
  const x = -width * { start: 0, middle: 0.5, end: 1 }[anchor]
  const baseline = central ? (ascent - descent) / 2 : 0
  const box = { x, y: baseline - ascent, width, height: ascent + descent }
  return { box, paths: `<g transform="translate(${x} ${baseline})">${paths.join('')}</g>` }
}
