import { existsSync } from 'node:fs'
import { concurrently } from 'concurrently'

const envFile = existsSync('../.dev/.env') ? '--env-file .dev/.env' : ''
const { result } = concurrently(
  [
    {
      name: 'backend',
      command: `uv --directory .. run ${envFile} uvicorn ashboard.app:app --reload --reload-dir backend --port 8000`,
    },
    { name: 'frontend', command: 'vite' },
  ],
  { prefix: 'name', killOthersOn: ['failure', 'success'] },
)

try {
  await result
} catch {
  process.exitCode = 1
}
