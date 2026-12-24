import assert from 'node:assert/strict'
import test from 'node:test'

import { browserTestConcurrency, browserTestFiles } from '../scripts/run-browser-tests.mjs'

test('browser test concurrency preserves a worker on low-core hosts', () => {
  assert.equal(browserTestConcurrency(1), 1)
  assert.equal(browserTestConcurrency(2), 1)
  assert.equal(browserTestConcurrency(3), 2)
})

test('browser test concurrency is capped at four workers', () => {
  assert.equal(browserTestConcurrency(5), 4)
  assert.equal(browserTestConcurrency(24), 4)
})

test('browser test concurrency rejects invalid parallelism values', () => {
  assert.throws(() => browserTestConcurrency(0), RangeError)
  assert.throws(() => browserTestConcurrency(1.5), RangeError)
})

test('browser runner resolves test files from its own location', () => {
  const files = browserTestFiles()
  assert.ok(files.length > 0)
  assert.ok(files.every((file) => file.endsWith('.test.mjs')))
})
