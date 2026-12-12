import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../..', import.meta.url))

function git(...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : undefined
}

export function buildVersion(version) {
  const commit = process.env.ASHBOARD_GIT_COMMIT?.trim()
    || (git('rev-parse', '--show-prefix') === '' && git('rev-parse', 'HEAD'))
  return commit ? `v${version} (${commit.slice(0, 10)})` : `v${version}`
}
