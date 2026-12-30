import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../..', import.meta.url))

function git(...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : undefined
}

/** 读取构建版本，优先用 ASHBOARD_GIT_COMMIT。仅在项目本身是仓库根目录时读取 HEAD，否则返回空串。 */
export function gitCommit() {
  return process.env.ASHBOARD_GIT_COMMIT?.trim() || (git('rev-parse', '--show-prefix') === '' && git('rev-parse', 'HEAD')) || ''
}
