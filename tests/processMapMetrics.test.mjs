import assert from 'node:assert/strict'
import test from 'node:test'
import { selectedProcessMetrics, formatResidentMemory } from '../helper/processMapMetrics.js'

const now = 1800000000000
const processName = 'Plex Main'
const inventory = [{ process_name: processName, enabled: true }, { process_name: 'Plex Second', enabled: true }]
const row = { name: processName, cpu_percent: 205.5, rss: 1048576, secret: 'must not escape' }
const snapshot = { timestamp: now / 1000, dumb_managed: [row] }
const project = overrides => selectedProcessMetrics({ inventory, processName, snapshot, now, ...overrides })

test('exact enabled inventory and one managed row, projected only', () => {
  assert.deepEqual(project(), { cpu: 205.5, rss: 1048576 })
  assert.equal(project({ processName: 'plex main' }), null)
  assert.equal(project({ processName: 'Plex Second' }), null)
  assert.equal(project({ inventory: [inventory[0], inventory[0]] }), null)
  assert.equal(project({ inventory: [{ ...inventory[0], enabled: false }] }), null)
  assert.equal(project({ inventory: [] }), null)
  assert.equal(project({ minimal: true }), null)
  assert.equal(project({ snapshot: { ...snapshot, dumb_managed: [], external: [row] } }), null)
  assert.equal(project({ snapshot: { ...snapshot, dumb_managed: [row, row] } }), null)
  assert.deepEqual(project({ snapshot: { ...snapshot, dumb_managed: [row, { name: 'Plex Second', cpu_percent: 3, rss: 4 }] }, processName: 'Plex Second' }), { cpu: 3, rss: 4 })
})

test('strict sample age and numeric values; keep zeros and independently valid values', () => {
  assert.deepEqual(project({ now: now + 30000 }), { cpu: 205.5, rss: 1048576 })
  for (const candidate of [undefined, null, NaN, Infinity, '1800000000', now / 1000 + 1, now / 1000 - 30.001]) {
    assert.equal(project({ snapshot: { ...snapshot, timestamp: candidate } }), null)
  }
  assert.deepEqual(project({ snapshot: { ...snapshot, dumb_managed: [{ ...row, cpu_percent: 0, rss: 0 }] } }), { cpu: 0, rss: 0 })
  for (const invalid of [undefined, null, '', '0', false, -1, NaN, Infinity]) {
    assert.deepEqual(project({ snapshot: { ...snapshot, dumb_managed: [{ ...row, cpu_percent: invalid }] } }), { cpu: null, rss: 1048576 })
    assert.equal(project({ snapshot: { ...snapshot, dumb_managed: [{ ...row, cpu_percent: invalid, rss: invalid }] } }), null)
  }
  assert.equal(formatResidentMemory(0), '0 B')
  assert.equal(formatResidentMemory(1048576), '1 MiB')
  assert.equal(formatResidentMemory(undefined), null)
})
