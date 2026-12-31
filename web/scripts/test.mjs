import { execFileSync, spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'

// Load the dashboard calendar once for all workers.
const meta = execFileSync(
  'uv',
  ['run', '--locked', 'python', '-c', 'from ashboard.api.charts import meta; print(meta().model_dump_json())'],
  { cwd: new URL('../../', import.meta.url), encoding: 'utf8' },
)

// Isolate the SSE clock, canvas globals and telemetry counters. Explicit runner
// options keep Node's native file boundaries for name filters and sharding.
const isolated = new Set(['audio-player', 'market-cache', 'market-stream', 'simulation-session', 'telemetry', 'watch-pip'])
const options = process.argv.slice(2)
const shared = []
const files = []
for (const file of readdirSync('tests')) {
  if (!file.endsWith('.test.mjs')) continue
  if (options.length || isolated.has(file.slice(0, -'.test.mjs'.length))) files.push('tests/' + file)
  else shared.push(file)
}
if (shared.length) files.push('tests/shared.mjs')
const run = spawnSync(process.execPath, ['--experimental-strip-types', '--import', './tests/setup.mjs', '--test', ...options, ...files], {
  stdio: 'inherit',
  env: { ...process.env, ASHBOARD_TEST_META: meta, ASHBOARD_TEST_FILES: JSON.stringify(shared) },
})
if (run.error) throw run.error
process.exitCode = run.status ?? 1
