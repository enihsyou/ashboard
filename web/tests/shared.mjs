import { suite } from 'node:test'

// Scope each file's beforeEach and afterEach hooks to its own tests.
for (const file of JSON.parse(process.env.ASHBOARD_TEST_FILES)) {
  await suite(file, () => import('./' + file))
}
