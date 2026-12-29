import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scenes } from './dashboard-scenes.mjs'

const args = process.argv.slice(2)
const available = Object.keys(scenes)
if (args.length === 1 && args[0] === '--list') {
  console.log(available.join('\n'))
  process.exit(0)
}
const url = new URL(/^https?:\/\//i.test(args[0]) ? args.shift() : 'http://localhost:5173/')
const names =
  args.length === 0
    ? available.filter(name => scenes[name].readme)
    : args.length === 1 && args[0] === '--all'
      ? available
      : [...new Set(args)]
for (const name of names) {
  if (!available.includes(name)) throw new Error(`Unknown screenshot "${name}". Choose from: ${available.join(', ')}`)
}
const output = process.env.ASHBOARD_SCREENSHOT_DIR
  ? resolve(process.env.ASHBOARD_SCREENSHOT_DIR)
  : fileURLToPath(new URL('../../docs/', import.meta.url))
const space = JSON.stringify(`ashboard previews ${process.pid}-${Date.now()}`)
const script = JSON.stringify(new URL('./capture-dashboard.mjs', import.meta.url).href)

// Ego imports the capture module outside the project, so it needs an absolute URL.
const options = JSON.stringify({ url: url.href, output, node: process.execPath, names })
const code = `const { capture } = await import(${script})
const task = await createTaskSpace(${space})
try {
  await capture(task.page('p1'), ${options})
} finally {
  await task.finish({ keep: [] })
}`
execFileSync('ego-browser', ['nodejs', '-e', code], { stdio: 'inherit' })
