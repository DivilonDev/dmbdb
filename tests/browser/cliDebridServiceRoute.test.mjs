import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import { chromium, firefox } from 'playwright'
import { buildVueComponentHarness } from '../support/vueComponentHarness.mjs'
import { holdNextServiceLock } from '../support/dashboardUpdatesFixture.mjs'

let server
let origin
let bundle

before(async () => {
  bundle = await buildVueComponentHarness(`
    import { createApp, h, ref } from 'vue'
    import ServiceToolsMenu from '~/components/ServiceToolsMenu.vue'
    import MediaProtectionDecisionModal from '~/components/MediaProtectionDecisionModal.vue'
    import ServicePage from '~/pages/services/[serviceId]/index.vue'
    const states = new Map()
    globalThis.useState = (key, initial) => {
      if (!states.has(key)) states.set(key, ref(initial()))
      return states.get(key)
    }
    const app = createApp(ServicePage)
    app.component('TabBar', {
      props: ['selectedTab', 'optionList'],
      emits: ['selected-tab'],
      setup(props, { emit }) {
        return () => h('nav', { 'aria-label': 'Service tabs' }, (props.optionList || []).map(option =>
          h('button', { type: 'button', key: option.value, onClick: () => emit('selected-tab', option.value) }, option.text)))
      },
    })
    app.component('ServiceToolsMenu', ServiceToolsMenu)
    app.component('MediaProtectionDecisionModal', MediaProtectionDecisionModal)
    window.cachedUpdate = name => states.get('serviceUpdateOperations').value[name]
    window.refreshOffer = (name, status) => {
      const operations = states.get('serviceUpdateOperations')
      operations.value = { ...operations.value, [name]: { ...window.cachedUpdate(name), update_status: status } }
    }
    app.mount('#app')
    window.__serviceRouteReady = true
    addEventListener('pagehide', () => app.unmount(), { once: true })
  `, { modules: {
    'vanilla-jsoneditor/themes/jse-theme-dark.css': '',
    '~/components/SetupStatusPanel.vue': 'export default { render: () => null }',
    '~/components/CleanuparrTransitionPanel.vue': 'export default { render: () => null }',
    '~/components/CleanuparrNativeCredentials.vue': 'export default { render: () => null }',
    '~/components/SelectComponent.vue': 'export default { render: () => null }',
    '~/components/WhisparrVersionPanel.vue': 'export default { render: () => null }',
    '~/components/BackupStorageSelector.vue': 'export default { render: () => null }',
    'axios': `export default { post: async (url, payload) => {
      const fixture = window.__serviceRouteFixture
      fixture.calls.push({ kind: 'http', url, payload })
      const result = fixture.installs.shift()
      if (result.held) await new Promise(resolve => { fixture.releaseInstall = resolve })
      if (result.conflict) throw { response: { status: 409, data: { detail: result.conflict } } }
      return { data: result }
    } }`,
    '~/services/useService.js': `
      import { processRepository } from '~/services/process.js'
      const makeService = kind => new Proxy({}, { get: (_, property) => {
        if (property === 'then') return undefined
        return async (...args) => {
          const fixture = window.__serviceRouteFixture
          fixture.calls.push({ kind, method: String(property), args })
          if (property === 'fetchProcess') return fixture.inventory.find(service => service.process_name === args[0]) || null
          if (property === 'fetchProcesses') return fixture.inventory
          if (property === 'getUpdateStatus' && fixture.checks) {
            await new Promise(resolve => { fixture.releaseInitialStatus = resolve })
            return { update_status: fixture.inventory[0].update_status }
          }
          if (property === 'runUpdateInstall') return processRepository().runUpdateInstall(...args)
          if (property === 'getCapabilities') return fixture.capabilities || {}
          if (property === 'getMediaProtectionPreflight') {
            const result = fixture.preflights.shift()
            if (result.held) await new Promise(resolve => { fixture.releasePreflight = resolve })
            return result
          }
          if (property === 'runUpdateCheck') {
            const result = fixture.checks.shift()
            if (result.failure) throw new Error(result.failure)
            return result
          }
          if (property === 'fetchServiceLogs') return { reset: true, chunk: 'CLI Debrid starting\\n', cursor: 20, file_id: 'fixture-log', size: 20 }
          if (property === 'getProcessConfigSchema' || property === 'getConfig' || property === 'getServiceUiStatus') return {}
          if (property === 'fetchServiceConfig') return null
          return {}
        }
      } })
      const processService = makeService('process')
      export default () => ({ processService, configService: makeService('config'), logsService: makeService('logs'), seerrSyncService: makeService('seerr'), aiService: makeService('ai') })
    `,
    '~/stores/processes.js': `export const useProcessesStore = () => ({ projectName: 'DUMB', processesLoaded: true, get processes() { return window.__serviceRouteFixture.inventory }, get getProcessesList() { return window.__serviceRouteFixture.inventory }, async getProcesses() { return window.__serviceRouteFixture.inventory } })`,
    '~/stores/status.js': `export const useStatusStore = () => ({ async refreshService(processName) { window.__serviceRouteFixture.calls.push({ kind: 'status', method: 'refreshService', args: [processName] }); return window.__serviceRouteFixture.status || { status: 'Running', healthy: true, health_status: 'healthy' } }, statusForService() { return { status: 'Running' } } })`,
    '~/stores/ui.js': `export const useUiStore = () => ({ loadLogTimestampFormat() {}, getSidebarPreferences() {} })`,
    '~/composables/useAiProviderProfiles.js': `import { ref } from 'vue'; export const useAiProviderProfiles = () => ({ selectedProfileId: ref(''), profileName: ref(''), profileBusy: ref(false), profileHydrating: ref(false), profileOptions: ref([]), selectedProfile: ref(null), editingProfile: ref(false), syncProfileSettings() {}, startNewProfile() {}, markProfileDirty() {}, async saveProfile() {}, async activateProfile() {}, async deleteProfile() {} })`,
    '~/composables/useInfiniDyskMigrationState.js': `import { ref } from 'vue'; export const useInfiniDyskMigrationState = () => ({ state: ref({}) })`,
    '~/composables/useInfiniDyskV2State.js': `import { ref } from 'vue'; export const useInfiniDyskV2State = () => ({ state: ref({ capabilities: {} }), update() {} })`,
    '@/composables/serviceActions': 'export const performServiceAction = async () => ({})',
  } })

  server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://fixture.invalid').pathname
    if (pathname === '/fixture.js') {
      response.setHeader('content-type', 'text/javascript')
      response.end(bundle)
      return
    }
    response.setHeader('content-type', 'text/html')
    response.end('<!doctype html><html><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
})

const service = (process_name, instance_name = undefined) => ({
  process_name,
  ...(instance_name ? { instance_name } : {}),
  config_key: 'cli_debrid',
  enabled: true,
  config: { logging: { log_file: '/config/logs/cli-debrid.log' } },
})

const cases = [
  { route: 'clyde', inventory: [service('CLI Debrid')], expectedProcess: 'CLI Debrid', expectedLabel: 'Clyde' },
  { route: 'cli-debrid', inventory: [service('CLI Debrid')], expectedProcess: 'CLI Debrid', expectedLabel: 'Clyde' },
  {
    route: 'clyde-archive',
    inventory: [service('CLI Debrid Main', 'Main'), service('CLI Debrid Archive', 'Archive')],
    expectedProcess: 'CLI Debrid Archive',
    expectedLabel: 'Clyde Archive',
  },
]

async function open(page, input) {
  page.on('pageerror', error => console.error('detail fixture page error:', error.message))
  page.on('console', message => { if (message.type() === 'error') console.error('detail fixture console error:', message.text()) })
  await page.addInitScript(value => {
    window.__serviceRouteFixture = { ...value, calls: [] }
    globalThis.process = { client: true }
    globalThis.useRoute = () => ({ params: { serviceId: value.route }, query: value.query || {} })
    globalThis.useToast = () => Object.fromEntries(['success', 'warning', 'error'].map(name => [name, () => window.__serviceRouteFixture.calls.push({ kind: 'toast', name })]))
    globalThis.navigateTo = async () => {}
  }, input)
  await page.goto(origin)
  await page.waitForFunction(() => window.__serviceRouteReady && document.querySelector('.dumb-page-title')?.textContent?.trim())
}

for (const [name, browserType] of [['chromium', chromium], ['firefox', firefox]]) {
  test(`${name}: a service lock cannot send major or playback consent for another target or session`, { timeout: 45000 }, async () => {
    const browser = await browserType.launch()
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(10000)
      const offer = { status: 'update_available', current_version: '1.0.0', available_version: '2.0.0', major_update_available: true, major_update_version: 'v2.0.0' }
      const busy = { protected: true, blocked: true, media_servers: [{ process_name: 'Plex', activity: { state: 'busy' } }] }
      await open(page, {
        route: 'Example', query: { utility: 'updates' },
        capabilities: { major_update_confirmation: true, media_library_protection: true },
        inventory: [{ process_name: 'Example', config_key: 'example', config: {}, supports_manual_update: true, update_status: offer }],
        checks: [{ status: 'no_update', current_version: 'v2.1.0' }],
        preflights: [busy, busy, { protected: false }], installs: [{ status: 'updated', current_version: 'v2.1.0' }],
      })
      const prompts = []
      page.on('dialog', async dialog => { prompts.push(dialog.message()); await dialog.accept() })
      const action = page.getByRole('button', { name: /Review major update/ })
      for (const change of ['target', 'session']) {
        await holdNextServiceLock(page)
        await action.click()
        await page.getByRole('button', { name: 'Keep server running' }).click()
        await page.waitForFunction(() => typeof window.releaseServiceLock === 'function')
        await page.evaluate(({ change, offer }) => {
          if (change === 'session') window.dispatchEvent(new Event('dumb:session-change'))
          else window.refreshOffer('Example', { ...offer, available_version: 'v2.1.0', major_update_version: 'v2.1.0' })
          window.releaseServiceLock()
        }, { change, offer })
        await page.waitForFunction(() => window.cachedUpdate('Example').operation === 'idle')
        assert.equal(await page.evaluate(() => window.cachedUpdate('Example').update_status.major_update_version), 'v2.1.0')
        assert.equal(await page.evaluate(() => window.__serviceRouteFixture.calls.some(call => call.kind === 'http')), false)
      }
      await action.click()
      await page.getByText('no_update', { exact: true }).waitFor()
      assert.equal(prompts.length, 3)
      assert.deepEqual(await page.evaluate(() => window.__serviceRouteFixture.calls.filter(call => call.kind === 'http').map(call => call.payload)),
        [{ process_name: 'Example', allow_override: false, confirm_major_version: 'v2.1.0' }])
    } finally { await browser.close() }
  })

  test(`${name}: an unverified major cannot install or reuse a contradictory conflict`, { timeout: 30000 }, async () => {
    const browser = await browserType.launch()
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(10000)
      const offer = { status: 'update_available', current_version: '1.0.0', available_version: '2.0.0', major_update_available: true, major_update_version: 'v2.0.0' }
      await open(page, {
        route: 'Example', query: { utility: 'updates' }, capabilities: { major_update_confirmation: true },
        inventory: [{ process_name: 'Example', config_key: 'example', config: {}, supports_manual_update: true, update_status: { ...offer, major_update_version: null } }],
        checks: [offer, offer, offer, offer],
        installs: [
          { conflict: { ...offer, reason: 'major_update_confirmation_required', major_update_available: false } },
          { conflict: { reason: 'major_update_target_changed', major_update_version: 'v2.0.0', available_version: '2.0.0', current_version: '1.0.0' } },
          { conflict: { ...offer, reason: 'major_update_target_changed', available_version: '2.0.1', message: 'Stale target 2.0.1' } },
          { conflict: { ...offer, reason: 'major_update_target_changed', major_update_version: null, protection_override: 'safe' } },
        ],
      })
      page.on('dialog', dialog => dialog.accept())
      await page.getByText(/Major version unverified/).waitFor()
      assert.equal(await page.getByRole('button', { name: /Install update|Review major update/ }).count(), 0)
      for (const [index, flagged] of [false, false, true, true].entries()) {
        await page.getByRole('button', { name: /Check for updates/ }).click()
        await page.getByRole('button', { name: /Review major update/ }).click()
        await page.getByText(/Check for updates again before installing/).waitFor()
        assert.equal(await page.getByText(/Major version unverified/).count(), flagged ? 1 : 0)
        assert.equal(await page.getByRole('button', { name: /Install update|Review major update/ }).count(), 0)
        const cached = await page.evaluate(() => window.cachedUpdate('Example'))
        assert.equal(cached.error, '')
        assert.deepEqual(cached.update_status, {
          status: 'blocked', reason: index === 0 ? 'major_update_confirmation_required' : 'major_update_target_changed',
          ...(flagged ? { major_update_available: true } : {}),
        })
      }
      assert.equal(await page.evaluate(() => window.__serviceRouteFixture.calls.filter(call => call.kind === 'http').length), 4)
    } finally { await browser.close() }
  })

  test(`${name}: major update review binds consent to one version and never retries a changed target`, { timeout: 60000 }, async () => {
    const browser = await browserType.launch({ headless: true })
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 850 } })
      page.setDefaultTimeout(10000)
      const offer = { status: 'update_available', current_version: '1.2.0', available_version: 'v2.0.0', major_update_available: true, major_update_version: 'v2.0.0' }
      await open(page, {
        route: 'Example', query: { utility: 'updates' }, capabilities: { major_update_confirmation: true, media_library_protection: true },
        inventory: [{ process_name: 'Example', config_key: 'example', config: {}, enabled: true, supports_manual_update: true, update_status: offer }],
        preflights: [{ protected: false }, { protected: true, blocked: true, media_servers: [{ process_name: 'Plex', activity: { state: 'busy' } }] }, { protected: false }],
        checks: [
          { ...offer, available_version: 'v2.0.1', major_update_version: 'v2.0.1' },
          { status: 'no_update', current_version: 'v2.0.1' },
        ],
        installs: [
          { conflict: { reason: 'major_update_target_changed', current_version: '1.2.0', available_version: 'v2.0.1', major_update_available: true, major_update_version: 'v2.0.1', message: 'Target changed. Review again.' } },
          { status: 'updated', current_version: 'v2.0.1' },
        ],
      })
      const installs = () => page.evaluate(() => window.__serviceRouteFixture.calls.filter(call => call.kind === 'http'))
      const prompts = []
      page.on('dialog', async dialog => {
        prompts.push(dialog.message())
        if (prompts.length === 1) await dialog.dismiss()
        else await dialog.accept()
      })
      await page.getByText(/Major update available: 1.2.0 → v2.0.0/).waitFor()
      const action = page.getByRole('button', { name: /Review major update/ })
      await action.click()
      assert.deepEqual(await installs(), [])
      await action.click()
      await page.getByText('Target changed. Review again.').waitFor()
      const assertMenu = async label => {
        await page.getByTitle('Close Updates panel.').click()
        const tools = page.getByRole('button', { name: 'Service tools' })
        assert.equal(await tools.locator('[aria-label="A tool has an active operation"]').count(), 1)
        await tools.click()
        const updates = page.getByRole('menuitem', { name: /Check versions and install/ })
        await updates.getByText(label, { exact: true }).waitFor()
        await updates.click()
      }
      await assertMenu('Major update')
      assert.equal((await installs()).length, 1)
      // The shared operation survives, but the offer cannot be inherited
      // by a new session without another check and explicit review.
      await action.click()
      const choice = page.getByRole('button', { name: 'Keep server running' })
      await choice.waitFor()
      await page.evaluate(() => window.dispatchEvent(new Event('dumb:session-change')))
      await choice.waitFor({ state: 'detached' })
      await page.getByText(/Check for updates again before installing/).waitFor()
      await assertMenu('Check major update')
      assert.equal(await action.count(), 0)
      await page.getByRole('button', { name: /Check for updates/ }).click()
      await action.click()
      await page.getByText('no_update', { exact: true }).waitFor()
      assert.deepEqual((await installs()).map(call => call.payload), [
        { process_name: 'Example', allow_override: false, confirm_major_version: 'v2.0.0' },
        { process_name: 'Example', allow_override: false, confirm_major_version: 'v2.0.1' },
      ])
      assert.match(prompts[0], /1\.2\.0 → v2\.0\.0[\s\S]*breaking changes[\s\S]*back up/)
      assert.match(prompts[2], /1\.2\.0 → v2\.0\.1/)
      assert.equal(prompts[3], prompts[2])
      assert.equal(await page.locator('[aria-label="A tool has an active operation"]').count(), 0)
    } finally { await browser.close() }
  })

  test(`${name}: a changed major after protection can be reviewed without reusing consent or the protection override`, { timeout: 45000 }, async () => {
    const browser = await browserType.launch({ headless: true })
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(10000)
      const offer = { status: 'update_available', current_version: '1.0.0', available_version: 'v2.0.0', major_update_available: true, major_update_version: 'v2.0.0' }
      await open(page, {
        route: 'Example', query: { utility: 'updates' }, capabilities: { major_update_confirmation: true },
        inventory: [{ process_name: 'Example', config_key: 'example', config: {}, enabled: true, supports_manual_update: true, update_status: offer }],
        checks: [{ status: 'no_update', current_version: 'v2.1.0' }],
        installs: [
          { status: 'protection_required', media_protection: { protected: true, blocked: true, media_servers: [{ process_name: 'Plex', activity: { state: 'busy' } }] } },
          { conflict: { reason: 'major_update_target_changed', current_version: '1.0.0', available_version: 'v2.1.0', major_update_available: true, major_update_version: 'v2.1.0', message: 'Target changed.' } },
          { status: 'updated', current_version: 'v2.1.0' },
        ],
      })
      const prompts = []
      page.on('dialog', async dialog => {
        prompts.push(dialog.message())
        if (prompts.length === 2) await dialog.dismiss()
        else await dialog.accept()
      })
      const action = page.getByRole('button', { name: /Review major update/ })
      await action.click()
      await page.getByRole('button', { name: 'Keep server running' }).click()
      await page.getByText(/Major update available: 1.0.0 → v2.1.0/).waitFor()
      const cached = await page.evaluate(() => window.cachedUpdate('Example'))
      assert.equal(cached.operation, 'idle')
      assert.equal(cached.update_status.status, 'blocked')
      assert.equal(cached.update_status.major_update_version, 'v2.1.0')
      assert.equal(cached.update_status.media_protection, undefined)
      await action.click()
      assert.equal(await page.evaluate(() => window.__serviceRouteFixture.calls.filter(call => call.kind === 'http').length), 2)
      await action.click()
      await page.getByText('no_update', { exact: true }).waitFor()
      assert.deepEqual(await page.evaluate(() => window.__serviceRouteFixture.calls.filter(call => call.kind === 'http').map(call => call.payload)), [
        { process_name: 'Example', allow_override: false, confirm_major_version: 'v2.0.0' },
        { process_name: 'Example', allow_override: false, confirm_major_version: 'v2.0.0', protection_override: 'keep_running' },
        { process_name: 'Example', allow_override: false, confirm_major_version: 'v2.1.0' },
      ])
      assert.equal(prompts.length, 3)
      assert.match(prompts[1], /1\.0\.0 → v2\.1\.0/)
      assert.equal(prompts[1], prompts[2])
    } finally { await browser.close() }
  })

  test(`${name}: cancelling playback protection keeps the offer, never the major approval or playback choice`, { timeout: 45000 }, async () => {
    const browser = await browserType.launch({ headless: true })
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(10000)
      const offer = { status: 'update_available', current_version: '1.0.0', available_version: 'v2.0.0', major_update_available: true, major_update_version: 'v2.0.0' }
      const busy = { protected: true, blocked: true, media_servers: [{ process_name: 'Plex', activity: { state: 'busy' } }] }
      const deferred = { status: 'protection_required', media_protection: busy }
      await open(page, {
        route: 'Example', query: { utility: 'updates' },
        capabilities: { major_update_confirmation: true, media_library_protection: true },
        inventory: [{ process_name: 'Example', config_key: 'example', config: {}, enabled: true, supports_manual_update: true, update_status: offer }],
        preflights: [{ protected: false }, { protected: false }, busy, busy, { protected: false }],
        checks: [{ status: 'no_update', current_version: 'v2.1.0' }],
        installs: [
          deferred,
          { conflict: { reason: 'major_update_target_changed', current_version: '1.0.0', available_version: 'v2.1.0', major_update_available: true, major_update_version: 'v2.1.0' } },
          deferred,
          { status: 'updated', current_version: 'v2.1.0' },
        ],
      })
      const prompts = []
      page.on('dialog', async dialog => { prompts.push(dialog.message()); await dialog.accept() })
      const action = page.getByRole('button', { name: /Review major update/ })
      const cancel = page.getByRole('button', { name: 'Defer operation' })
      const requests = () => page.evaluate(() => window.__serviceRouteFixture.calls.filter(call => call.kind === 'http').map(call => call.payload))
      await action.click()
      await cancel.click() // Late protection for the original major.
      await action.click()
      await page.getByText(/Major update available: 1.0.0 → v2.1.0/).waitFor()
      await action.click()
      await cancel.click() // Preflight protection for the new 409 offer.
      assert.equal((await requests()).length, 2)
      await action.click()
      await page.getByRole('button', { name: 'Keep server running' }).click()
      await cancel.click() // Protection changed again during dispatch.
      assert.equal((await requests()).length, 3)
      await action.click()
      await page.getByText('no_update', { exact: true }).waitFor()
      assert.deepEqual((await requests()).map(request => [request.confirm_major_version, request.protection_override]), [
        ['v2.0.0', undefined], ['v2.0.0', undefined], ['v2.1.0', 'keep_running'], ['v2.1.0', undefined],
      ])
      assert.deepEqual(prompts.map(message => message.match(/→ (v[^?]+)/)?.[1]), ['v2.0.0', 'v2.0.0', 'v2.1.0', 'v2.1.0', 'v2.1.0'])
    } finally { await browser.close() }
  })

  test(`${name}: offer changes close playback review, invalidate pending checks and reject a late 409`, { timeout: 45000 }, async () => {
    const browser = await browserType.launch({ headless: true })
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(10000)
      const offer = { status: 'update_available', current_version: '1.0.0', available_version: 'v2.0.0', major_update_available: true, major_update_version: 'v2.0.0' }
      const busy = { protected: true, blocked: true, media_servers: [{ process_name: 'Plex', activity: { state: 'busy' } }] }
      const conflict = { reason: 'major_update_target_changed', current_version: '1.0.0', available_version: 'v2.1.0', major_update_available: true, major_update_version: 'v2.1.0' }
      await open(page, {
        route: 'Example', query: { utility: 'updates' },
        capabilities: { major_update_confirmation: true, media_library_protection: true },
        inventory: [{ process_name: 'Example', config_key: 'example', config: {}, enabled: true, supports_manual_update: true, update_status: offer }],
        preflights: [{ protected: false }, busy, { ...busy, held: true }, { protected: false }],
        checks: [], installs: [{ conflict }, { conflict, held: true }],
      })
      const prompts = []
      page.on('dialog', async dialog => { prompts.push(dialog.message()); await dialog.accept() })
      const action = page.getByRole('button', { name: /Review major update/ })
      const choice = page.getByRole('button', { name: 'Keep server running' })
      await action.click()
      await page.getByText(/Major update available: 1.0.0 → v2.1.0/).waitFor()
      await action.click()
      await choice.waitFor()
      await page.evaluate(() => window.refreshOffer('Example', { ...window.cachedUpdate('Example').update_status, checked_at: 123 }))
      assert.equal(await choice.isVisible(), true, 'timestamps alone must not discard a decision')
      const next = { ...offer, available_version: 'v2.2.0', major_update_version: 'v2.2.0' }
      await page.evaluate(status => window.refreshOffer('Example', status), next)
      await choice.waitFor({ state: 'detached' })
      await page.getByText(/Major update available: 1.0.0 → v2.2.0/).waitFor()
      await action.click()
      await page.waitForFunction(() => !!window.__serviceRouteFixture.releasePreflight)
      await page.evaluate(status => {
        window.refreshOffer('Example', { ...status, current_version: '1.0.1' })
        window.__serviceRouteFixture.releasePreflight()
      }, next)
      await page.getByText(/Major update available: 1.0.1 → v2.2.0/).waitFor()
      assert.equal(await choice.count(), 0)
      await action.click()
      await page.waitForFunction(() => !!window.__serviceRouteFixture.releaseInstall)
      await page.evaluate(status => {
        window.refreshOffer('Example', { ...status, current_version: '1.0.1', available_commit_sha: 'new-source' })
        window.__serviceRouteFixture.releaseInstall()
      }, next)
      await page.waitForFunction(() => window.cachedUpdate('Example').operation === 'idle')
      assert.equal(await page.evaluate(() => window.cachedUpdate('Example').update_status.available_commit_sha), 'new-source')
      assert.equal(await page.evaluate(() => window.__serviceRouteFixture.calls.filter(call => call.kind === 'http').length), 2)
      assert.equal(prompts.length, 4)
      await page.getByText(/Major update available: 1.0.1 → v2.2.0/).waitFor()
    } finally { await browser.close() }
  })

  test(`${name}: saved release and override require separate major decisions`, { timeout: 45000 }, async () => {
    const browser = await browserType.launch({ headless: true })
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(10000)
      const offer = { status: 'blocked', reason: 'release', current_version: '2.39.0', available_version: 'v3.0.1', major_update_available: true, major_update_version: 'v3.0.1' }
      await open(page, {
        route: 'Example', query: { utility: 'updates' },
        capabilities: { configured_source_install: true, major_update_confirmation: true },
        inventory: [{ process_name: 'Example', config_key: 'example', config: { release_version_enabled: true, release_version: 'v3.0.1' }, enabled: true, supports_manual_update: true, update_status: offer }],
        checks: [offer, { status: 'no_update', current_version: 'v3.0.1' }],
        installs: [
          { conflict: { reason: 'major_update_confirmation_required', current_version: '2.39.0', available_version: 'v4.0.0', major_update_available: true, major_update_version: 'v4.0.0', message: 'Confirm the override.' } },
          { conflict: { reason: 'major_update_target_changed', message: 'Recheck this source.' } },
          { status: 'updated', current_version: 'v3.0.1' },
        ],
      })
      const prompts = []
      page.on('dialog', async dialog => { prompts.push(dialog.message()); await dialog.accept() })
      const override = page.getByRole('button', { name: /Override \+ latest/ })
      await override.click()
      await page.getByText('Confirm the override.').waitFor()
      const configured = page.getByRole('button', { name: /Install configured release/ })
      assert.equal(await configured.isDisabled(), true, 'override challenge cannot be reused for a configured release')
      assert.equal(prompts.length, 1)
      await override.click()
      await page.getByText('Recheck this source.').waitFor()
      await page.getByText(/Check for updates again before installing/).waitFor()
      assert.equal(await override.isDisabled(), true)
      assert.equal(await configured.isDisabled(), true)
      assert.equal(await page.getByText(/Major update available:/).count(), 0)
      await page.getByRole('button', { name: /Check for updates/ }).click()
      await configured.click()
      await page.getByText('no_update', { exact: true }).waitFor()
      const requests = await page.evaluate(() => window.__serviceRouteFixture.calls.filter(call => call.kind === 'http').map(call => call.payload))
      assert.deepEqual(requests, [
        { process_name: 'Example', allow_override: true },
        { process_name: 'Example', allow_override: true, confirm_major_version: 'v4.0.0' },
        { process_name: 'Example', target: 'configured', allow_override: false, confirm_major_version: 'v3.0.1' },
      ])
      assert.match(prompts[1], /v4\.0\.0/)
      assert.match(prompts[2], /v3\.0\.1/)
    } finally { await browser.close() }
  })

  test(`${name}: Audiobookshelf shows held major guidance without offering a generic major install`, { timeout: 30000 }, async () => {
    const browser = await browserType.launch({ headless: true })
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(10000)
      const held = { status: 'blocked', reason: 'major_update_requires_selection', current_version: '2.39.0', available_version: 'v2.39.0', major_update_available: true, major_update_version: 'v3.0.1' }
      await open(page, {
        route: 'Audiobookshelf', query: { utility: 'updates' },
        inventory: [{ process_name: 'Audiobookshelf', config_key: 'audiobookshelf', config: {}, enabled: true, supports_manual_update: true, update_status: held }],
        checks: [{ ...held, status: 'update_available', reason: null, current_version: '2.38.0' }],
      })
      await page.getByText(/Major update available: 2.39.0 → v3.0.1/).waitFor()
      await page.getByText(/set release_version to v3.0.1/).waitFor()
      assert.equal(await page.getByRole('button', { name: /Install update|Review major update/ }).count(), 0)
      await page.getByRole('button', { name: /Check for updates/ }).click()
      await page.getByRole('button', { name: /Install v2.39.0/ }).waitFor()
      assert.equal(await page.evaluate(() => window.__serviceRouteFixture.calls.some(call => call.method === 'runUpdateInstall')), false)
    } finally { await browser.close() }
  })

  test(`${name}: service checks display backend errors inline and discard stale install offers`, { timeout: 60000 }, async () => {
    const browser = await browserType.launch({ headless: true })
    try {
      const page = await browser.newPage({ viewport: { width: name === 'chromium' ? 1280 : 390, height: 850 } })
      page.setDefaultTimeout(15000)
      const message = 'GitHub API rate limit reached. Retry after 2030-01-01 12:00:00 UTC.'
      const available = { status: 'update_available', available_version: 'v2.3.0' }
      await open(page, {
        route: 'InfiniDysk',
        inventory: [{
          process_name: 'InfiniDysk', config_key: 'infinidysk', enabled: true, supports_manual_update: true,
          config: { runtime_generation: '2' }, update_status: available,
        }],
        checks: [
          { status: 'error', reason: 'version_check_failed', message },
          { status: 'no_update', message: 'No updates available.' },
          available,
          { failure: 'Update check unavailable.' },
        ],
      })
      await page.getByRole('button', { name: 'Service tools' }).click()
      await page.getByRole('menuitem', { name: /Check versions and install/ }).click()
      const check = page.getByRole('button', { name: /Check for updates/ })
      const install = page.getByRole('button', { name: /Install update/ })
      await install.waitFor()
      await check.click()
      await page.getByText(message, { exact: true }).waitFor()
      // A slow status read from page load must not revive the earlier offer.
      await page.evaluate(() => window.__serviceRouteFixture.releaseInitialStatus())
      assert.equal(await install.count(), 0)
      assert.equal(await page.getByText(message, { exact: true }).count(), 1)
      await check.click()
      await page.getByText('no_update', { exact: true }).waitFor()
      assert.equal(await page.getByText(message, { exact: true }).count(), 0)
      assert.equal(await install.count(), 0)
      await check.click()
      await install.waitFor()
      await check.click()
      await page.getByText('Update check unavailable.', { exact: true }).waitFor()
      assert.equal(await install.count(), 0)
      const calls = await page.evaluate(() => window.__serviceRouteFixture.calls)
      assert.equal(calls.filter(call => call.method === 'runUpdateCheck').length, 4)
      assert.ok(!calls.some(call => call.method === 'runUpdateInstall' || call.kind === 'toast'))
    } finally { await browser.close() }
  })

  test(`${name}: service header distinguishes deferred recovery and missing pressure from a healthy check`, { timeout: 30000 }, async () => {
    const browser = await browserType.launch({ headless: true })
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 850 } })
      await open(page, { ...cases[0], status: {
        status: 'running', health_status: 'degraded', restart: {
          restart_attempts: 0,
          recovery: { state: 'deferred', reason: 'Waiting for I/O pressure to subside.', next_check_at: 1700000000, deadline_at: 1700000180 },
          pressure: { source: 'unavailable', age_seconds: null },
        },
      } })
      const header = page.getByTestId('restart-status')
      await header.getByText('Restart deferred').waitFor()
      const text = await header.innerText()
      assert.match(text, /Waiting for I\/O pressure to subside/)
      assert.match(text, /Next check:/)
      assert.match(text, /Deadline:/)
      assert.match(text, /Pressure data unavailable/)
      assert.doesNotMatch(text, /0%|Invalid Date|Healthy/)
    } finally { await browser.close() }
  })

  test(`${name}: Clyde aliases resolve in the real service detail page without changing saved process names`, { timeout: 90000 }, async () => {
    const browser = await browserType.launch({ headless: true })
    try {
      for (const fixture of cases) {
        const page = await browser.newPage()
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        await open(page, fixture)
        assert.equal(await page.locator('.dumb-page-title').innerText(), fixture.expectedLabel)
        assert.equal(await page.getByTestId('restart-status').count(), 0, 'older controllers do not show a synthetic recovery')
        const retainedLookups = await page.evaluate(expected => window.__serviceRouteFixture.calls.filter(call => call.method === 'fetchProcess' && call.args[0] === expected), fixture.expectedProcess)
        assert.equal(retainedLookups.length, 1, 'detail lookup uses the exact saved process_name')
        const routeScopedCalls = await page.evaluate(() => window.__serviceRouteFixture.calls.filter(call => [
          'fetchProcess', 'getProcessConfigSchema', 'fetchServiceConfig', 'refreshService',
        ].includes(call.method)))
        assert.ok(routeScopedCalls.length >= 3, 'the detail page loads its process, config schema and status')
        assert.ok(routeScopedCalls.every(call => call.args[0] === fixture.expectedProcess), 'all route-scoped API lookups keep the exact saved process_name')

        await page.getByRole('button', { name: 'Service Logs', exact: true }).click()
        await page.getByRole('cell', { name: fixture.expectedLabel, exact: true }).waitFor()
        const logCalls = await page.evaluate(expected => window.__serviceRouteFixture.calls.filter(call => call.kind === 'logs' && call.method === 'fetchServiceLogs' && call.args[0] === expected), fixture.expectedProcess)
        assert.equal(logCalls.length, 1, 'log requests use the exact saved process_name')
        assert.deepEqual(errors, [])
        await page.close()
      }
    } finally {
      await browser.close()
    }
  })
}
