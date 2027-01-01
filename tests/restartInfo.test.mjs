import test from 'node:test'
import assert from 'node:assert/strict'
import { extractRestartInfo, restartHistory, restartPressure, restartRecovery, serviceRestartEntry } from '../helper/restartInfo.js'

test('recovery and PSI work with raw and wrapped counters, including a second normalization', () => {
  const stats = {
    restart_attempts: 3,
    recovery: { state: 'deferred', reason: 'Resource pressure', next_check_at: 1700000000, deadline_at: 1700000180 },
    pressure: { source: 'cgroup', active: true, io: 25.14, cpu: 0, memory: null, age_seconds: 2.4 },
  }
  for (const source of [{ restart: stats }, { restart: { stats } }, { restart_stats: stats }, { restart: extractRestartInfo({ restart: stats }) }]) {
    const info = extractRestartInfo(source)
    const history = restartHistory(info)
    assert.equal(history.stats.restart_attempts, 3)
    assert.equal(restartPressure(history), null)
    assert.equal(restartRecovery(history), null)
    assert.deepEqual(restartRecovery(info), {
      state: 'deferred', label: 'Restart deferred', reason: 'Resource pressure',
      nextCheck: new Date(1700000000000).toLocaleString(), deadline: new Date(1700000180000).toLocaleString(),
    })
    assert.equal(restartPressure(info), 'Cgroup pressure elevated · I/O 25.1% · Memory unknown · CPU 0.0% · Sample age: 2s')
  }
})

test('old snapshots, unknown states and missing pressure do not invent a healthy or zero reading', () => {
  for (const data of [null, {}, { restart: { restart_attempts: 2 } }, { restart: { recovery: { state: 'constructor' } } }]) {
    const info = extractRestartInfo(data)
    assert.equal(restartRecovery(info), null)
    assert.equal(restartPressure(info), null)
  }
  for (const pressure of [{ source: 'unavailable', io: 0 }, { source: 'host', age_seconds: null }, { source: 'other', age_seconds: 0 }]) {
    assert.equal(restartPressure({ pressure }), 'Pressure data unavailable')
  }
  assert.equal(restartPressure({ pressure: { source: 'host', io: -1, memory: 101, cpu: '0', age_seconds: 0 } }),
    'Host pressure · I/O unknown · Memory unknown · CPU unknown · Sample age: 0s')
  for (const state of ['starting', 'waiting', 'blocked', 'escalated', 'recovered']) {
    const result = restartRecovery({ recovery: { state, next_check_at: null, deadline_at: Number.MAX_VALUE } })
    assert.equal(result.state, state)
    assert.equal(result.nextCheck, null)
    assert.equal(result.deadline, null)
  }
})

test('legacy policy edits preserve only the selected service startup budget, including an explicit zero', () => {
  const overrides = { unhealthy_threshold: 4 }
  for (const startup_budget_seconds of [0, 240]) {
    const previous = { process_name: 'Series', startup_budget_seconds, max_restarts: 1 }
    assert.deepEqual(serviceRestartEntry('Series', overrides, previous), { process_name: 'Series', startup_budget_seconds, ...overrides })
    assert.deepEqual(serviceRestartEntry('Movies', overrides, previous), { process_name: 'Movies', ...overrides })
  }
  assert.deepEqual(serviceRestartEntry('Series', {}, { process_name: 'Series' }), { process_name: 'Series' })
})
