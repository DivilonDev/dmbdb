import assert from 'node:assert/strict'
import test from 'node:test'
import { nativeSetupAvailable, nativeSetupSummary } from '../helper/infinidyskV2SetupChecks.js'
import { infinidyskV2ReviewNotes, nativeImporterVersion } from '../helper/infinidyskV2Presentation.js'
import { infinidyskV2Repository } from '../services/infinidyskV2.js'

const capabilities = {
  api_version: '2.24.0', infinidysk_v2: true, infinidysk_v2_migration: true, infinidysk_v2_migration_protocol: 1,
  infinidysk_v2_setup_checks: true, infinidysk_v2_setup_checks_protocol: 1, infinidysk_v2_postgres: true,
}
const major = { runtime_generation: '2', protocol: 1, blocking_job_count: 0 }
const state = { major, capabilities, majorStatusConfirmed: true, postgresStatusConfirmed: true }
const report = {
  protocol: 1, category_status: 'ready', missing_categories: 0, fuse_tuning: 'not_applicable',
  rclone_refresh: 'available', restart_required: false, review: 'a'.repeat(64),
}

test('native setup requires the active generation, current status, exact capabilities and no recovery', () => {
  assert.equal(nativeSetupAvailable(state), true)
  assert.equal(nativeSetupAvailable({ ...state, majorJob: { status: 'completed', can_rollback: true } }), true)
  for (const change of [
    { api_version: '2.23.0' }, { infinidysk_v2: 'true' }, { infinidysk_v2_migration: false }, { infinidysk_v2_migration_protocol: '1' },
    { infinidysk_v2_setup_checks: undefined }, { infinidysk_v2_setup_checks: 'true' }, { infinidysk_v2_setup_checks_protocol: '1' }, { infinidysk_v2_setup_checks_protocol: 2 },
  ]) assert.equal(nativeSetupAvailable({ ...state, capabilities: { ...capabilities, ...change } }), false)
  for (const change of [
    { major: { ...major, job: { status: 'recovery_required' } } }, { majorStatusConfirmed: false }, { postgresStatusConfirmed: false }, { major: { ...major, runtime_generation: '1' } },
    { major: { ...major, protocol: '1' } }, { major: { ...major, blocking_job_count: 1 } }, { majorPreviewPending: true },
    { majorJob: { status: 'recovery_required' } }, { majorJob: { status: 'completed', recovery_required: true } },
    { majorJob: { status: 'completed', cleanup: { state: 'deleting' } } }, { majorJob: { status: 'prepared' } },
    { postgresJob: { status: 'copying' } }, { postgresMutation: { action: 'postgresStart', status: 'uncertain' } },
  ]) assert.equal(nativeSetupAvailable({ ...state, ...change }), false)
})

test('native setup exposes only typed summaries and a validated review for an available action', () => {
  assert.equal(nativeSetupSummary(report).review, report.review)
  for (const change of [
    { protocol: '1' }, { category_status: 'constructor' }, { missing_categories: '0' }, { missing_categories: -1 },
    { fuse_tuning: ['supported'] }, { rclone_refresh: 'unknown' }, { restart_required: 1 }, { review: 'A'.repeat(64) },
    { restart_required: true }, { fuse_tuning: 'supported' }, { review: null }, { review: ['a'.repeat(64)] }, { rclone_refresh: 'custom' },
  ]) assert.equal(nativeSetupSummary({ ...report, ...change }), null)
  for (const rclone_refresh of ['configured', 'custom', 'locked', 'upgrade_required', 'unverified', 'not_applicable']) {
    const summary = nativeSetupSummary({ ...report, review: null, rclone_refresh, fuse_tuning: 'restart_required', connection: 'private fixture' })
    assert.equal(summary.review, null)
    assert.match(summary.fuse, /InfiniDysk restarts/)
    assert.doesNotMatch(JSON.stringify(summary), /private fixture/)
  }
})

test('setup endpoints are explicit and session-bound without auth replay or credential payloads', async () => {
  const calls = []
  const repository = infinidyskV2Repository({
    get: async (...args) => { calls.push(args); return { data: report } },
    post: async (...args) => { calls.push(args); return { data: report } },
  })
  assert.equal(await repository.setupChecks(), report)
  await assert.rejects(repository.enableRcloneRefresh('x'.repeat(64)))
  await repository.enableRcloneRefresh(report.review)
  assert.deepEqual(calls, [
    ['/api/process/infinidysk-v2/setup-checks', { timeout: 15000, skipAuthReplay: true }],
    ['/api/process/infinidysk-v2/rclone-refresh', { review: report.review, enable: true }, { timeout: 60000, skipAuthReplay: true }],
  ])
})

test('review notes honor the retained importer, keep unknown warnings and never infer a fresh importer', () => {
  const preview = {
    mode: 'migrate', importer_version: 'v2.4.0', target: { importer_version: 'v2.3.1' },
    warnings: ['The v1 migration importer uses v2.3.1, can read NNTP, and requires a real contained rehearsal.', 'Other warning'],
  }
  assert.equal(nativeImporterVersion(preview.target, preview), 'v2.3.1')
  assert.equal(nativeImporterVersion({ importer_version: null }, preview), null)
  assert.equal(nativeImporterVersion({ importer_version: 'private fixture' }, preview), null)
  assert.equal(nativeImporterVersion({}), undefined)
  const prepared = infinidyskV2ReviewNotes(preview, { prepared: true })
  assert.match(prepared.notes[0].message, /pinned v2\.3\.1 importer/)
  assert.deepEqual(prepared.additional, ['Other warning'])
  assert.equal(infinidyskV2ReviewNotes({ mode: 'fresh', importer_version: null, warnings: [] }).notes.length, 0)
})
