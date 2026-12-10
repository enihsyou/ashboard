import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // 后端开发服务器；/api 下的请求（含 SSE）转发过去
    proxy: {
      '/api': 'http://127.0.0.1:8000',
    },
  },
})
