import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import manifest from './package.json' with { type: 'json' }
import { buildVersion } from './scripts/build-version.mjs'

export default defineConfig({
  plugins: [react()],
  define: {
    'import.meta.env.ASHBOARD_BUILD_VERSION': JSON.stringify(buildVersion(manifest.version)),
    'import.meta.env.ASHBOARD_REPOSITORY_URL': JSON.stringify(manifest.repository.url),
  },
  server: {
    port: 5173,
    // 后端开发服务器；/api 下的请求（含 SSE）转发过去
    proxy: {
      '/api': 'http://127.0.0.1:8000',
    },
  },
})
