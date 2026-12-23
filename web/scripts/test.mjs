import { execFileSync, spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'

// Load the same calendar as the dashboard once for all isolated test processes.
const meta = execFileSync('uv', ['run', '--locked', 'python', '-c',
  'from ashboard.api.charts import meta; print(meta().model_dump_json())',
], { cwd: new URL('../../', import.meta.url), encoding: 'utf8' })
const files = readdirSync('tests').filter(file => file.endsWith('.test.mjs')).map(file => 'tests/' + file)
const run = spawnSync(process.execPath, [
  '--experimental-strip-types', '--import', './tests/setup.mjs', '--test', ...process.argv.slice(2), ...files,
], { stdio: 'inherit', env: { ...process.env, ASHBOARD_TEST_META: meta } })
if (run.error) throw run.error
process.exitCode = run.status ?? 1
