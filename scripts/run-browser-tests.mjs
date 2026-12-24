import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import os from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export function browserTestConcurrency(availableParallelism) {
  if (!Number.isSafeInteger(availableParallelism) || availableParallelism < 1) {
    throw new RangeError('availableParallelism must be a positive integer')
  }

  return Math.min(4, Math.max(1, availableParallelism - 1))
}

export function runBrowserTests({ built = false, availableParallelism = os.availableParallelism() } = {}) {
  const browserTestDirectory = new URL('../tests/browser/', import.meta.url)
  const testFiles = readdirSync(browserTestDirectory)
    .filter((file) => file.endsWith('.test.mjs'))
    .sort()
    .map((file) => join(fileURLToPath(browserTestDirectory), file))
  const args = ['--test', `--test-concurrency=${browserTestConcurrency(availableParallelism)}`, ...testFiles]
  const env = built ? { ...process.env, DUMB_TEST_BUILT: '1' } : process.env
  const result = spawnSync(process.execPath, args, { env, stdio: 'inherit' })

  if (result.error) {
    console.error(`Unable to start browser tests: ${result.error.message}`)
    return 1
  }

  return result.status ?? 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runBrowserTests({ built: process.argv.includes('--built') })
}
