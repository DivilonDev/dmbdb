import test from 'node:test'
import assert from 'node:assert/strict'
import { setupBatchOperation, setupBatchPlan } from '../helper/setupBatch.js'

const base = {
  id: 'media::provider', label: 'Provider', service_key: 'sonarr', action: 'provider.decypharr',
  automation: 'automatic', execution: 'failed', verification: 'failed',
  missing_inputs: [], retryable: true,
}
const run = { run_id: 'one', status: 'partial', actions: [base] }

test('batch fails closed for interactive, deferred, ambiguous and already scheduled changes', () => {
  for (const override of [
    { automation: 'unknown' }, { automation: 'manual' }, { automation: 'unsupported' },
    { explicit_only: true }, { explicit_consent: true }, { retryable: false }, { previewable: true },
    { execution: 'waiting_input' }, { action: 'account' }, { action: 'arr_connections' },
    { kind: 'native_transition' }, { missing_inputs: ['key'] }, { missing_inputs: null },
    { retry_exhausted: true }, { next_retry_at: 'later' }, { internal: true }, { deferred_by_user: true },
    { pending_protection_restart: true }, { execution: 'partial' }, { execution: 'declined' },
    { execution: 'already_present', verification: 'passed' }, { execution: 'applied', verification: 'unavailable' },
  ]) assert.equal(setupBatchOperation({ ...base, ...override }, true), null, JSON.stringify(override))
  for (const override of [{ status: 'abandoned' }, { status: 'running' }, { cancel_requested: true }, { errors: ['startup'] }]) {
    assert.deepEqual(setupBatchPlan({ ...run, ...override }, [base]), [])
  }
})

test('apply requires eligibility, saved choices need opt-in and existing settings are only checked', () => {
  assert.equal(setupBatchOperation(base), 'apply')
  const saved = { ...base, automation: 'after_input' }
  assert.equal(setupBatchOperation(saved), null)
  assert.equal(setupBatchOperation(saved, true), 'apply')
  assert.equal(setupBatchOperation({ ...base, action: 'runtime' }), 'recheck')
  assert.equal(setupBatchOperation({ ...base, execution: 'applied' }), 'recheck')
})

test('queue stays in scope, resolves prerequisites in order and excludes missing or cyclic dependencies', () => {
  const next = { ...base, id: 'next', prerequisites: [base.id] }
  const both = { ...run, actions: [base, next] }
  assert.deepEqual(setupBatchPlan(both, [next]), [])
  assert.deepEqual(setupBatchPlan(both, both.actions).map(item => item.id), [base.id, 'next'])
  const cycle = [{ ...base, prerequisites: ['next'] }, next]
  assert.deepEqual(setupBatchPlan({ ...run, actions: cycle }, cycle), [])
  assert.deepEqual(setupBatchPlan({ ...both, actions: [{ ...base, execution: 'applied', verification: 'passed' }, next] }, [next]).map(item => item.id), ['next'])
})
