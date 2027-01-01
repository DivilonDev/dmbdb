import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createPinia } from 'pinia'
import { groupOnboardingServices } from '../helper/onboardingServiceGroups.js'
import { sourceOptionUpdates } from '../helper/sourceSelection.js'
import { configuredSourceTargetInstalled, resolveConfiguredSourceTarget } from '../helper/configuredSourceTarget.js'
import { buildSettingsUtilityCatalog } from '../helper/settingsUtilities.js'

const storeSource = fs.readFileSync(new URL('../stores/onboarding.js', import.meta.url), 'utf8')
  .replace("import { defineStore } from 'pinia'", 'import { defineStore } from ' + JSON.stringify(import.meta.resolve('pinia')))
  .replace("import useService from '~/services/useService.js'", "const useService = () => { throw new Error('Unexpected network request') }")
  .replace("import { useProcessesStore } from '~/stores/processes.js'", "const useProcessesStore = () => ({ projectName: 'DUMB' })")
  .replace("import { useSetupArrangementsStore } from '~/stores/setupArrangements.js'", 'const useSetupArrangementsStore = () => ({})')
  .replace(/from ['"]~\/([^'"]+\.js)['"]/g, (_match, file) => 'from ' + JSON.stringify(new URL('../' + file, import.meta.url).href))
const { useOnboardingStore } = await import('data:text/javascript;base64,' + Buffer.from(storeSource).toString('base64'))
const defaults = { port: 8789, config_dir: '/chaptarr/config', release_version_enabled: false, release_version: 'latest', branch_enabled: false, branch: 'develop', commit_sha: '' }
const metadata = { key: 'chaptarr', name: 'Chaptarr', service_options: defaults }
function makeStore(advertised = true) {
  const store = useOnboardingStore(createPinia())
  store._coreMeta = []
  store._optionalMeta = advertised ? [structuredClone(metadata)] : []
  store.optionalServices = advertised ? ['chaptarr'] : []
  return store
}

test('Chaptarr is optional library automation with advertised path and source options retained in review', () => {
  const store = makeStore()
  assert.equal(groupOnboardingServices([metadata])[0].key, 'library-automation')
  assert.deepEqual(store.servicesMetaWithOptions, ['chaptarr'])
  store.setUserServiceOptions('chaptarr', { port: 8790, config_dir: '/example/books/config' })
  const commit = 'a'.repeat(40)
  store.setUserServiceOptions('chaptarr', sourceOptionUpdates('commit_sha', commit, defaults))
  assert.deepEqual(store.reviewPayload.optional_services, ['chaptarr'])
  const options = store.reviewPayload.optional_service_options.chaptarr
  assert.equal(options.port, 8790)
  assert.equal(options.config_dir, '/example/books/config')
  assert.equal(resolveConfiguredSourceTarget({ ...defaults, ...options }, 'chaptarr').value, commit)
  store.setUserServiceOptions('chaptarr', sourceOptionUpdates('branch_enabled', true, { ...defaults, ...options }))
  const target = resolveConfiguredSourceTarget({ ...defaults, ...store.reviewPayload.optional_service_options.chaptarr }, 'chaptarr')
  assert.equal(target.kind, 'branch')
  assert.equal(target.value, 'develop')
  assert.equal(configuredSourceTargetInstalled(target, { configured_target_kind: 'branch', configured_target_installed: true, current_version: 'develop-abc', available_version: 'develop-def' }), false)
})

test('older backend catalogs never acquire Chaptarr options or database actions from frontend fallbacks', () => {
  const store = makeStore(false)
  store.setUserServiceOptions('chaptarr', { port: 8790, commit_sha: 'a'.repeat(40) })
  assert.deepEqual(store.servicesMetaWithOptions, [])
  assert.deepEqual(store.reviewPayload.optional_services, [])
  assert.deepEqual(store.reviewPayload.optional_service_options, {})
  assert.deepEqual(buildSettingsUtilityCatalog({ processes: [{ config_key: 'chaptarr', process_name: 'Chaptarr', enabled: true, config: { enabled: true } }], capabilities: { database_health_metrics: true, postgres_migration: true, arr_postgres_migration: true } }), [])
})

function bookStore() {
  const store = makeStore()
  store._capabilities = { setup_arrangements: true }
  Object.assign(store._optionalMeta[0].service_options, {
    core_service: '', audiobook_category: 'chaptarr', ebook_category: 'chaptarr-ebooks',
    audiobook_root: '', ebook_root: '', use_prowlarr: false, use_audiobookshelf: false, use_cleanuparr: false,
  })
  store._optionalMeta[0].service_option_choices = {
    core_service: ['', 'decypharr', 'infinidysk', 'altmount', 'unsupported'].map(value => ({ value, label: value || 'Manual' })),
  }
  store.coreServices = [{ name: 'decypharr' }, { name: 'infinidysk' }]
  store._Config = { altmount: { enabled: true } }
  return store
}

test('available, already enabled or template-default cores cannot opt Chaptarr in', () => {
  const store = bookStore()
  const options = () => store.setupPayload.optional_service_options.chaptarr
  store._optionalMeta[0].service_options.core_service = 'infinidysk'
  store._optionalMeta[0].service_options.use_prowlarr = true
  assert.deepEqual(options(), { core_service: '' })
  assert.deepEqual(store.chaptarrSetup.choices.map(choice => choice.value), ['decypharr', 'infinidysk', 'altmount'])
  for (const value of [null, undefined, '', 'unsupported', ['decypharr'], 'altmount, decypharr']) {
    store.setUserServiceOptions('chaptarr', { core_service: value, use_prowlarr: true })
    assert.deepEqual(options(), { core_service: '' })
  }
  store.setUserServiceOptions('chaptarr', { core_service: 'infinidysk' })
  assert.equal(options().core_service, 'infinidysk')
  assert.equal(options().use_prowlarr, false)
  store.coreServices = []
  assert.deepEqual(options(), { core_service: '' })
  store.setUserServiceOptions('chaptarr', { core_service: 'altmount' })
  assert.equal(options().core_service, 'altmount')
  store._Config.altmount.enabled = false
  assert.deepEqual(options(), { core_service: '' })
})

test('Chaptarr is submitted once; clearing the core drops automation without touching independent choices', () => {
  const store = bookStore()
  store.setUserServiceOptions('chaptarr', {
    core_service: 'decypharr', audiobook_category: 'spoken', ebook_category: 'print',
    audiobook_root: '/books', ebook_root: '/books', use_prowlarr: true, use_audiobookshelf: true,
    use_cleanuparr: true, port: 8790,
  })
  store.arrangementValues = { 'chaptarr::quality_profile': 7, 'chaptarr::abs_token': 'fixture', 'sonarr.Series::quality_profile': 5 }
  assert.equal(store.setupPayload.optional_service_options.chaptarr.audiobook_category, 'spoken')
  assert.equal(store.setupPayload.arrangement.values['chaptarr::quality_profile'], 7)
  for (const core of store.setupPayload.core_services) assert.equal('chaptarr' in core.service_options, false)
  store.setUserServiceOptions('chaptarr', { core_service: '' })
  assert.deepEqual(store.setupPayload.optional_service_options.chaptarr, { core_service: '', port: 8790, use_cleanuparr: true })
  assert.deepEqual(store.setupPayload.arrangement.values, { 'sonarr.Series::quality_profile': 5 })
  store.setUserServiceOptions('chaptarr', { core_service: 'infinidysk' })
  assert.deepEqual(store.setupPayload.optional_service_options.chaptarr, {
    core_service: 'infinidysk', port: 8790, use_cleanuparr: true,
    audiobook_category: 'chaptarr', ebook_category: 'chaptarr-ebooks', audiobook_root: '', ebook_root: '',
    use_prowlarr: false, use_audiobookshelf: false,
  })
  assert.deepEqual(store.setupPayload.arrangement.values, { 'sonarr.Series::quality_profile': 5 })
})

test('root and companion edits forget only the affected Chaptarr choices', () => {
  const store = bookStore()
  store.setUserServiceOptions('chaptarr', {
    core_service: 'decypharr', audiobook_root: '/spoken', ebook_root: '/print',
    use_audiobookshelf: true, use_prowlarr: true,
  })
  store.arrangementValues = {
    'chaptarr::audiobookshelf_api_key': 'books-fixture', 'audiobookshelf::api_key': 'other-fixture',
    'chaptarr::audiobook_quality_profile': 1, 'chaptarr::audiobook_metadata_profile': 2,
    'chaptarr::ebook_quality_profile': 3, 'chaptarr::ebook_metadata_profile': 4,
    'prowlarr.First::arr_instances': ['chaptarr', 'radarr.Main'], 'prowlarr.Second::arr_instances': ['chaptarr'],
    'cleanuparr.Main::arr_instances': ['chaptarr'],
  }
  assert.deepEqual(store.setupPayload.arrangement.values, store.arrangementValues)
  store.setUserServiceOptions('chaptarr', { audiobook_root: '/new-root', use_audiobookshelf: false, use_prowlarr: false })
  const remainder = {
    'audiobookshelf::api_key': 'other-fixture',
    'chaptarr::ebook_quality_profile': 3, 'chaptarr::ebook_metadata_profile': 4,
    'prowlarr.First::arr_instances': ['radarr.Main'], 'prowlarr.Second::arr_instances': [],
    'cleanuparr.Main::arr_instances': ['chaptarr'],
  }
  assert.deepEqual(store.arrangementValues, remainder)
  store.setUserServiceOptions('chaptarr', { ebook_root: '', use_audiobookshelf: true, use_prowlarr: true })
  delete remainder['chaptarr::ebook_quality_profile']
  delete remainder['chaptarr::ebook_metadata_profile']
  assert.deepEqual(store.setupPayload.arrangement.values, remainder)
})

test('only managed book connections require distinct categories and valid optional paths', () => {
  const store = bookStore()
  store.setUserServiceOptions('chaptarr', { core_service: 'decypharr' })
  assert.equal(store.chaptarrSetup.error, '')
  for (const category of ['', '_books', 'a'.repeat(65), 'books/first', 'books first']) {
    store.setUserServiceOptions('chaptarr', { ebook_category: category })
    assert.match(store.chaptarrSetup.error, /category/)
  }
  store.setUserServiceOptions('chaptarr', { ebook_category: 'CHAPTARR' })
  assert.match(store.chaptarrSetup.error, /different/)
  store.setUserServiceOptions('chaptarr', { ebook_category: 'books-1' })
  for (const path of ['books', '/', '//books', '/books/../files', '/books\n', '/' + 'a'.repeat(1024)]) {
    store.setUserServiceOptions('chaptarr', { ebook_root: path })
    assert.match(store.chaptarrSetup.error, /absolute folder/)
  }
  store.setUserServiceOptions('chaptarr', { audiobook_root: '/books', ebook_root: '/books/print' })
  assert.match(store.chaptarrSetup.error, /separate folders/)
  store.setUserServiceOptions('chaptarr', { ebook_root: '/books/' })
  assert.equal(store.chaptarrSetup.error, '')
  store.setUserServiceOptions('chaptarr', { core_service: '' })
  assert.equal(store.chaptarrSetup.error, '')
})

test('automatic mixed roots allow profile choices until the library layout changes', () => {
  const store = bookStore()
  store.setUserServiceOptions('chaptarr', { core_service: 'decypharr' })
  store.arrangementValues = { 'chaptarr::audiobook_quality_profile': 2, 'chaptarr::ebook_metadata_profile': 3 }
  assert.deepEqual(store.setupPayload.arrangement.values, store.arrangementValues)
  store.setUserServiceOptions('chaptarr', { audiobook_root: '/spoken' })
  assert.deepEqual(store.arrangementValues, {})
  store.arrangementValues = { 'chaptarr::audiobook_quality_profile': 6, 'chaptarr::ebook_metadata_profile': 7 }
  assert.deepEqual(store.setupPayload.arrangement.values, { 'chaptarr::audiobook_quality_profile': 6 })
  store.setUserServiceOptions('chaptarr', { audiobook_root: '' })
  assert.deepEqual(store.arrangementValues, {})
})

test('existing Chaptarr requires an explicit decision and submits no unedited settings', () => {
  const store = bookStore()
  store._Config.chaptarr = {
    enabled: true, port: 8890, branch: 'custom', core_service: 'decypharr',
    audiobook_category: 'spoken', ebook_category: 'reading', audiobook_root: '/audio', ebook_root: '/books',
    use_audiobookshelf: true, use_prowlarr: false,
  }
  store.setUserServiceOptions('chaptarr', { port: 4444, branch: 'stale' })
  assert.equal(store.chaptarrSetup.needsChoice, true)
  assert.deepEqual(store.reviewPayload.optional_services, [])
  assert.deepEqual(store.reviewPayload.optional_service_options, {})
  store.setUserServiceOptions('chaptarr', { core_service: 'decypharr' })
  assert.equal(store.chaptarrSetup.options.ebook_category, 'reading')
  assert.equal(store.chaptarrSetup.options.use_audiobookshelf, true)
  assert.deepEqual(store.reviewPayload.optional_service_options.chaptarr, { core_service: 'decypharr' })
  store.setUserServiceOptions('chaptarr', { audiobook_category: 'new-audio' })
  assert.deepEqual(store.reviewPayload.optional_service_options.chaptarr, { core_service: 'decypharr', audiobook_category: 'new-audio' })
  store.setUserServiceOptions('chaptarr', { core_service: 'infinidysk' })
  assert.deepEqual(store.reviewPayload.optional_service_options.chaptarr, { core_service: 'infinidysk', use_audiobookshelf: false })
  store.setUserServiceOptions('chaptarr', { core_service: '' })
  assert.deepEqual(store.reviewPayload.optional_service_options.chaptarr, { core_service: '' })
})

test('lost connection metadata cannot trap an existing Chaptarr review or replay a draft', () => {
  const store = bookStore()
  store._Config.chaptarr = { enabled: true, core_service: 'decypharr' }
  assert.equal(store.chaptarrDecisionRequired, true)
  store.setUserServiceOptions('chaptarr', { core_service: 'decypharr', use_audiobookshelf: true })
  store.arrangementValues = { 'chaptarr::audiobookshelf_api_key': 'fixture' }
  delete store._optionalMeta[0].service_option_choices
  assert.equal(store.chaptarrDecisionRequired, false)
  assert.equal(store.servicesMetaWithOptions.includes('chaptarr'), false)
  assert.deepEqual(store.setupPayload.optional_services, [])
  assert.deepEqual(store.setupPayload.optional_service_options, {})
  assert.deepEqual(store.setupPayload.arrangement.values, {})
  assert.deepEqual(store.setupPayload.core_services.map(core => core.name), ['decypharr', 'infinidysk'])
  store._optionalMeta = []
  assert.equal(store.chaptarrDecisionRequired, false)
  assert.deepEqual(store.setupPayload.optional_services, [])
})

test('Prowlarr-only setup keeps an eligible existing target but never forwards stale book credentials', () => {
  const store = makeStore(false)
  store._Config = { chaptarr: { enabled: true, core_service: 'decypharr', use_prowlarr: true } }
  store.arrangementValues = { 'chaptarr::audiobookshelf_api_key': 'fixture', 'prowlarr.Main::arr_instances': ['chaptarr'] }
  assert.deepEqual(store.setupPayload.arrangement.values, { 'prowlarr.Main::arr_instances': ['chaptarr'] })
  store._Config.chaptarr.use_prowlarr = false
  assert.deepEqual(store.setupPayload.arrangement.values, { 'prowlarr.Main::arr_instances': [] })
})

test('legacy and missing Chaptarr metadata never receive retained setup edits', () => {
  for (const missing of ['capability', 'choices', 'field']) {
    const store = bookStore()
    store.setUserServiceOptions('chaptarr', { core_service: 'decypharr', use_audiobookshelf: true, port: 8790 })
    store.arrangementValues = { 'chaptarr::abs_token': 'fixture' }
    if (missing === 'capability') store._capabilities.setup_arrangements = false
    if (missing === 'choices') delete store._optionalMeta[0].service_option_choices
    if (missing === 'field') delete store._optionalMeta[0].service_options.core_service
    assert.deepEqual(store.chaptarrSetup.choices, [])
    assert.deepEqual(store.setupPayload.optional_service_options.chaptarr, { port: 8790 })
    assert.deepEqual(store.setupPayload.arrangement.values, {})
    store.optionalServices = []
    assert.deepEqual(store.setupPayload.optional_service_options, {})
    for (const core of store.setupPayload.core_services) assert.deepEqual(core.service_options, {})
  }
})

test('Chaptarr database health uses explicit capability advertisement without enabling unsupported migration', () => {
  const rows = buildSettingsUtilityCatalog({ processes: [{ config_key: 'chaptarr', process_name: 'Chaptarr', enabled: true, config: { enabled: true } }], capabilities: { database_health_metrics: true, database_health_service_keys: ['chaptarr'], postgres_migration: true } })
  assert.deepEqual(rows[0].tools.map(tool => tool.id), ['database-health'])
})

test('Chaptarr native Arr log dispatch preserves native time, severity and multiline diagnostics', async () => {
  const source = fs.readFileSync(new URL('../helper/ServiceTypeLP.js', import.meta.url), 'utf8')
    .replace('import { SERVICE_KEY } from "~/constants/enums.js";', 'const SERVICE_KEY = {}')
    .replace(/import \{ logsParser } from ["']~\/helper\/logsParser\.js["'];/, 'const logsParser = () => []')
    .replace(/from ["']~\/helper\/([^"']+\.js)["']/g, (_match, file) => 'from ' + JSON.stringify(new URL('../helper/' + file, import.meta.url).href))
  const { serviceTypeLP } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
  const [sport] = serviceTypeLP({ serviceKey: 'sportarr', processName: 'Sports', logsRaw: '[2026-12-12 16:00:00.123 +02:00] [WRN] Event delayed\nRetry later' })
  assert.equal(sport.timestamp.toISOString(), '2026-12-12T14:00:00.123Z')
  assert.equal(sport.level, 'WARN')
  assert.equal(sport.message, 'Event delayed\nRetry later')
  const [entry] = serviceTypeLP({ serviceKey: 'chaptarr', processName: 'Custom book manager', logsRaw: '2026-12-12 16:00:00.123|ERROR|ImportService|Import failed\nDiagnostic continuation' })
  assert.equal(entry.timestamp.getTime(), new Date('2026-12-12T16:00:00.123').getTime())
  assert.equal(entry.level, 'ERROR')
  assert.equal(entry.process, 'ImportService')
  assert.match(entry.message, /Import failed\nDiagnostic continuation/)
})


test('Chaptarr migration eligibility requires an explicit new-backend service advertisement', () => {
  const process = { config_key: 'chaptarr', process_name: 'Chaptarr', enabled: true, config: { enabled: true } }
  for (const capabilities of [null, { postgres_migration: true }, { arr_postgres_migration: true },
    { postgres_migration: true, postgres_migration_service_keys: [] },
    { postgres_migration: true, postgres_migration_service_keys: ['sonarr'] },
    { postgres_migration: true, postgres_migration_service_keys: ['chaptarr'] },
    { postgres_migration: true, postgres_migration_service_keys: ['chaptarr'], chaptarr_postgres_migration_scope_review: 'true' },
    { postgres_migration: 'true', postgres_migration_service_keys: ['chaptarr'] }]) {
    const rows = buildSettingsUtilityCatalog({ processes: [process], capabilities })
    assert.equal(rows.some(row => row.tools.some(tool => tool.id === 'database-migration')), false)
  }
  const rows = buildSettingsUtilityCatalog({ processes: [process], capabilities: { postgres_migration: true, postgres_migration_service_keys: ['chaptarr'], chaptarr_postgres_migration_scope_review: true } })
  assert.deepEqual(rows[0].tools.map(tool => tool.id), ['database-migration'])
})
