import { build } from 'vite'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const out = new URL('../../.cache/', import.meta.url)
const [{ output }] = await build({
  root,
  configFile: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    write: false,
    lib: { entry: 'src/analysis-demo/standalone.tsx', formats: ['iife'], name: 'AnalysisDemo' },
  },
})
const script = output.find(item => item.type === 'chunk').code
const css = output.find(item => item.fileName.endsWith('.css')).source
const page = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>中国联通 · AI 分析演示</title>
<style>${css}</style></head><body><div id="root"></div>
<script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`
await mkdir(out, { recursive: true })
await writeFile(new URL('analysis-demo.html', out), page)
