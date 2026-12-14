import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const url = new URL(process.argv[2] ?? 'http://localhost:5173/')
if (!['http:', 'https:'].includes(url.protocol) || process.argv.length > 3) {
  throw new Error('Usage: pnpm --dir web screenshots [http(s)://host:port/]')
}
const output = process.env.ASHBOARD_SCREENSHOT_DIR
  ? resolve(process.env.ASHBOARD_SCREENSHOT_DIR)
  : fileURLToPath(new URL('../../docs/', import.meta.url))
const space = JSON.stringify('ashboard previews ' + Date.now())
const script = JSON.stringify(new URL('./capture-dashboard.mjs', import.meta.url).href)

// Ego runs each round outside the project. Load the module by absolute URL.
function run(code) {
  execFileSync('ego-browser', ['nodejs', '-e', code], { stdio: 'inherit' })
}

run(`const { capture } = await import(${script})
const task = await createTaskSpace(${space})
await capture(task.page('p1'), ${JSON.stringify(url.href)}, ${JSON.stringify(output)}, ${JSON.stringify(process.execPath)})`)
run(`const task = await useTaskSpace(${space}); await task.finish({ keep: [] })`)
