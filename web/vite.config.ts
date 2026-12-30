import { readFileSync } from 'node:fs'
import { Resvg } from '@resvg/resvg-js'
import react from '@vitejs/plugin-react'
import pngToIco from 'png-to-ico'
import { defineConfig } from 'vite'
import manifest from './package.json' with { type: 'json' }
import { gitCommit } from './scripts/build-version.mjs'

export default defineConfig({
  build: { target: 'esnext' },
  plugins: [
    react(),
    {
      name: 'dashboard-icons',
      apply: 'build',
      transformIndexHtml: {
        order: 'post',
        handler: () => [
          { tag: 'link', attrs: { rel: 'icon', type: 'image/x-icon', href: '/favicon.ico' }, injectTo: 'head-prepend' },
          { tag: 'link', attrs: { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' } },
        ],
      },
      async generateBundle() {
        const svg = readFileSync(new URL('./src/favicon.svg', import.meta.url))
        const render = (size: number) =>
          new Resvg(svg, {
            fitTo: { mode: 'width', value: size },
            font: { loadSystemFonts: false },
          })
            .render()
            .asPng()
        const ico = await pngToIco([16, 32, 48].map(render))
        this.emitFile({ type: 'asset', fileName: 'favicon.ico', source: ico })
        this.emitFile({ type: 'asset', fileName: 'apple-touch-icon.png', source: render(180) })
      },
    },
  ],
  define: {
    'import.meta.env.ASHBOARD_BUILD_VERSION': JSON.stringify(`v${manifest.version}`),
    'import.meta.env.ASHBOARD_GIT_COMMIT': JSON.stringify(gitCommit()),
    'import.meta.env.ASHBOARD_REPOSITORY_URL': JSON.stringify(manifest.repository.url),
  },
  server: {
    port: 5173,
    // 后端开发服务器；/api 下的请求（含 SSE 和 WebSocket）转发过去
    proxy: {
      '/api': { target: 'http://127.0.0.1:8000', ws: true },
    },
  },
})
