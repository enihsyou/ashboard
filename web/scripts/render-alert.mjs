// Render the real component without starting speech or recording an alert.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { runnerImport } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const {
  module: { AlertStack },
} = await runnerImport(root + 'src/alerts/AlertStack.tsx', { root })
const {
  module: { anomalyNotice },
} = await runnerImport(root + 'src/alerts/alert-notice.ts', { root })
const item = JSON.parse(readFileSync(0, 'utf8'))
const toasts = [{ id: 1, ...anomalyNotice(item.event, item.changePct) }]
process.stdout.write(renderToStaticMarkup(createElement(AlertStack, { toasts })))
