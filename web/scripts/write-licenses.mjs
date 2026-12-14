import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const reactDom = require.resolve('react-dom/package.json')
const scheduler = createRequire(reactDom).resolve('scheduler/package.json')
const licenses = [
  ['ashboard', new URL('../../LICENSE', import.meta.url)],
  ['Brightpixels', join(dirname(require.resolve('brightpixels')), 'LICENSE.txt')],
  ['React', join(dirname(require.resolve('react/package.json')), 'LICENSE')],
  ['React DOM', join(dirname(reactDom), 'LICENSE')],
  ['Scheduler', join(dirname(scheduler), 'LICENSE')],
]

const notice = licenses.map(([name, path]) => `${name}\n${readFileSync(path, 'utf8').trim()}`)
writeFileSync(new URL('../dist/assets/LICENSES.txt', import.meta.url), `${notice.join('\n\n')}\n`)
