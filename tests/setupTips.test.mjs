import assert from 'node:assert/strict'
import test from 'node:test'
import { setupChecklistActions, setupChecklistGroups } from '../helper/setupChecklistPresentation.js'
import { readSetupTipPreference, setupTipDigest, setupTipOwner, setupTips } from '../helper/setupTips.js'

const task = (id, overrides = {}) => ({
  id, service_key: 'custom_service', label: 'Review ' + id, automation: 'manual',
  execution: 'waiting_input', verification: 'not_checked', ...overrides,
})

test('tips follow the checklist scope, instances and live outcomes for arbitrary services', () => {
  const run = { actions: [
    task('optional', { instance_key: 'Main', explicit_only: true, required: false }),
    task('other', { instance_key: 'Archive' }),
    task('incoming', { service_key: 'other_app', target: 'custom_service.Main', required: true, verification: 'failed' }),
    task('internal', { internal: true }), task('manual', { execution: 'user_confirmed' }),
    task('saved', { execution: 'applied' }), task('skip', { execution: 'not_applicable' }),
    task('running', { execution: 'running' }), task('checked', { execution: 'applied', verification: 'passed' }),
  ] }
  const before = structuredClone(run)
  const collect = () => setupTips(setupChecklistGroups(setupChecklistActions(run, { serviceKey: 'custom_service', instanceKey: 'Main' })))
  assert.deepEqual(collect().map(tip => [tip.id, tip.required]), [['incoming', true], ['optional', false]])
  assert.match(collect()[0].advice, /failed check/)
  assert.deepEqual(run, before)
  Object.assign(run.actions[2], { execution: 'already_present', verification: 'passed' })
  assert.deepEqual(collect().map(tip => tip.id), ['optional'])
})

test('recommendations distinguish missing information, dependencies, deferred tasks and runtime evidence without copying private data', () => {
  const actions = [
    task('input', { missing_inputs: ['private-input'] }),
    task('blocked', { execution: 'waiting_dependency' }),
    task('later', { deferred_by_user: true }),
    task('runtime', {
      requires_runtime_verification: true, required_setting_keys: ['private-setting'],
      evidence: { setting_changes: [{ key: 'private-setting', state: 'changed' }], restart_required: true },
    }),
    task('retry', { execution: 'partial' }),
  ].map(item => ({ ...item, values: { password: 'private-password' }, reason: 'private-error', instructions: ['private-url'] }))
  const tips = setupTips(setupChecklistGroups(actions))
  assert.equal(tips.length, 5)
  const patterns = [/fields/, /prerequisite/, /later/, /Restart/, /already be in place/]
  tips.forEach((tip, index) => assert.match(tip.advice, patterns[index]))
  assert.doesNotMatch(JSON.stringify(tips), /private-/)
  assert.deepEqual(setupTips(), [])
})

test('account, installation and setup run identities isolate tip preferences', async () => {
  const auth = { isAuthEnabled: true, isAuthenticated: true, authMode: 'local', user: { username: 'private-user' } }
  const preferences = { mode: 'server', snapshot: { principal_scope: 'account', installation_id: 'a', principal_id: 'first' } }
  const first = setupTipOwner(auth, preferences)
  assert.notDeepEqual(first, setupTipOwner(auth, { ...preferences, snapshot: { ...preferences.snapshot, principal_id: 'second' } }))
  assert.notDeepEqual(first, setupTipOwner(auth, { ...preferences, snapshot: { ...preferences.snapshot, installation_id: 'b' } }))
  assert.equal(setupTipOwner({ ...auth, isAuthenticated: false }, preferences), null)
  assert.equal(setupTipOwner(auth, { mode: 'server', snapshot: null }), null)
  assert.notDeepEqual(setupTipOwner(auth, { mode: 'browser' }), setupTipOwner({ isAuthEnabled: false }, { mode: 'browser' }))
  const token = await setupTipDigest(['tip', 'one', 'private-id'])
  assert.notEqual(token, await setupTipDigest(['tip', 'two', 'private-id']))
  assert.deepEqual(readSetupTipPreference(JSON.stringify({ disabled: false, hidden: [token, token, 'private-id', null] })), { disabled: false, hidden: [token] })
  assert.deepEqual(readSetupTipPreference('broken'), { disabled: false, hidden: [] })
  assert.deepEqual(readSetupTipPreference('{"disabled":"true","hidden":[]}'), { disabled: false, hidden: [] })
})

test('task advice follows the technical service and action even across renamed instances', () => {
  const cases = [
    ['sonarr', 'policy', /episode language/],
    ['prowlarr', 'arr_connection', /indexers/],
    ['jellyfin', 'devices', /transcode/],
    ['postgres', 'backups', /isolated database/],
    ['rclone', 'consumer_paths', /remote read/],
    ['cli_debrid', 'native_setup', /Clyde/],
  ]
  for (const [service_key, action, pattern] of cases) {
    const item = task('tip', { service_key, action, instance_key: 'custom-label', missing_inputs: ['private-input'] })
    const [tip] = setupTips([{ label: 'Instance', actions: [item] }])
    assert.match(tip.advice, pattern)
    assert.doesNotMatch(tip.advice, /private-input/)
    item.verification = 'failed'
    assert.match(setupTips([{ actions: [item] }])[0].advice, /failed check/)
  }
  for (const [service_key, action] of [['__proto__', 'toString'], ['sonarr', 'constructor'], ['unknown', 'devices']]) {
    const [tip] = setupTips([{ actions: [task('other', { service_key, action })] }])
    assert.match(tip.advice, /Follow the instructions/)
  }
})
