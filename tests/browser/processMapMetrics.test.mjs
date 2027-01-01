import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { buildVueComponentHarness } from '../support/vueComponentHarness.mjs'

// Real page and store, mocked transport/inventory only. Existing app clock is
// supplied as a controllable ref without starting a second timer or feed.
const bundle = await buildVueComponentHarness(`
  import { createApp, ref, computed, watch, onMounted, onBeforeUnmount, nextTick, useId, reactive } from 'vue'
  import { createPinia } from 'pinia'
  import ProcessMap from '~/pages/process-map.vue'
  import ServiceGraph from '~/components/ServiceGraph.vue'
  import { METRICS_SHARED_CONTEXT } from '~/helper/processMapMetrics.js'
  import { useMetricsStore } from '~/stores/metrics.js'
  Object.assign(globalThis, { ref, computed, watch, onMounted, onBeforeUnmount, nextTick, useId })
  globalThis.calls = { graph: 0, startup: 0, feeds: 0 }
  const app = createApp(ProcessMap)
  const pinia = createPinia()
  app.use(pinia)
  const store = useMetricsStore(pinia)
  const clock = ref(1800000000000)
  const setSnapshot = data => { store.latestSnapshot = data }
  Object.assign(globalThis, { store, clock, setSnapshot, unmountMap: () => app.unmount() })
  app.provide(METRICS_SHARED_CONTEXT, { clock, snapshot: computed(() => store.latestSnapshot) })
  app.component('ServiceGraph', ServiceGraph)
  app.mount('#app')
`, { defines: { 'process.client': 'true' }, modules: {
  '~/stores/processes.js': `export const useProcessesStore = () => ({ processesLoaded: true, getProcessesList: globalThis.mapServices, getProcesses: async () => {} })`,
  '~/stores/status.js': `export const useStatusStore = () => ({ status: 'connected', statusByName: new Map(), statusForService: service => ({ status: service.enabled ? 'running' : 'stopped' }) })`,
  '~/services/useService.js': `export default () => ({ processService: {
    getDependencyGraph: async () => { globalThis.calls.graph++; throw new Error('fixture graph unavailable') },
    getStartupStatus: async () => { globalThis.calls.startup++; throw new Error('fixture startup unavailable') },
  } })`,
  '~/helper/sharedFeed.js': `export function openFeed() {
    globalThis.calls.feeds++
    const feed = new EventTarget()
    feed.readyState = 1
    feed.close = () => {}
    globalThis.feed = feed
    return feed
  }`,
  '@/services/auth': `export const refreshTokenForWebSocket = async () => false`,
} })

const inventory = count => Array.from({ length: count }, (_, index) => ({
  process_name: 'Service ' + String(index).padStart(2, '0'), config_key: 'plex', enabled: true,
}))
const sample = { timestamp: 1800000000, dumb_managed: [
  { name: 'Service 00', cpu_percent: 0, rss: 0 },
  { name: 'Service 01', cpu_percent: 145, rss: 1048576 },
] }

for (const [count, mobile] of [[1, false], [43, true]]) {
  test('selected metrics without network work: ' + count + ' services, ' + (mobile ? 'phone' : 'desktop'), async t => {
    const browser = await chromium.launch({ headless: true })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: mobile ? 375 : 1440, height: 900 }, hasTouch: mobile })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="app"></div>' }))
    await page.goto('http://fixture.invalid/process-map')
    await page.evaluate(services => { globalThis.mapServices = services }, inventory(count))
    await page.addScriptTag({ content: bundle, type: 'module' })
    await page.waitForSelector('.inspector-title h2')
    await page.waitForFunction(count => window.calls.graph === count && window.calls.startup === 1, count)
    const baseline = await page.evaluate(() => calls)
    const readout = page.locator('.inspector-resource-metrics')
    await page.evaluate(snapshot => setSnapshot(snapshot), sample)
    await readout.waitFor()
    assert.match(await readout.innerText(), /0\.0%/)
    assert.match(await readout.innerText(), /0 B/)
    assert.equal(await page.locator('#map-inspector').getAttribute('aria-live'), null)
    const announcement = await page.locator('#map-inspector [role=status]').innerText()
    const filter = page.getByRole('searchbox', { name: 'Filter services' })
    await filter.focus()
    await page.evaluate(snapshot => setSnapshot({ ...snapshot, dumb_managed: [{ name: 'Service 00', cpu_percent: 175, rss: 2097152 }] }), sample)
    assert.match(await readout.innerText(), /175\.0%/)
    assert.equal(await filter.evaluate(el => document.activeElement === el), true)
    assert.equal(await page.locator('#map-inspector [role=status]').innerText(), announcement)
    await filter.fill('Service 00')
    await filter.fill('')
    await page.setViewportSize({ width: mobile ? 420 : 1200, height: 800 })
    await page.evaluate(() => { clock.value += 30001 })
    await readout.waitFor({ state: 'detached' })
    assert.deepEqual(await page.evaluate(() => calls), baseline)
    await page.evaluate(() => { clock.value = 1800000000000 })
    await page.evaluate(snapshot => setSnapshot(snapshot), sample)
    if (count > 1) {
      await page.getByRole('button', { name: /^Service 01:/ }).first().click()
      await page.waitForFunction(() => document.querySelector('.inspector-title h2')?.textContent === 'Service 01')
      assert.match(await readout.innerText(), /145\.0%/)
      assert.match(await readout.innerText(), /1 MiB/)
    }
    await page.evaluate(() => store.invalidateSnapshot())
    await readout.waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => calls.feeds), 0)
    // Inject a controlled old transport only after verifying no feed was created by the map.
    await page.evaluate(snapshot => {
      store.resume()
      const previous = feed
      store.invalidateSnapshot({ resume: true })
      previous.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'snapshot', data: snapshot }) }))
    }, sample)
    assert.equal(await page.evaluate(() => store.latestSnapshot), null)
    assert.equal(await page.evaluate(() => calls.feeds), 2, 'active session replacement opens precisely one replacement feed')
    await page.evaluate(snapshot => {
      feed.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'snapshot', data: snapshot }) }))
    }, sample)
    assert.deepEqual(await page.evaluate(() => store.latestSnapshot), sample)
    await readout.waitFor()
    await page.evaluate(() => store.invalidateSnapshot())
    await readout.waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => calls.feeds), 2, 'invalid context never opens a feed')
    await page.evaluate(() => { unmountMap(); store.disconnect() })
    assert.equal(await readout.count(), 0)
    assert.deepEqual(errors, [])
  })
}

for (const count of [1, 43]) {
  test('Minimal mode has no resource readout or graph/metrics requests: ' + count, async t => {
    const browser = await chromium.launch({ headless: true })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 375, height: 900 } })
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="app"></div>' }))
    await page.goto('http://fixture.invalid/process-map')
    await page.evaluate(services => {
      globalThis.mapServices = services
      localStorage.setItem('dumb.minimalMode', 'true')
    }, inventory(count))
    await page.addScriptTag({ content: bundle, type: 'module' })
    await page.waitForSelector('.inspector-title h2')
    await page.evaluate(snapshot => setSnapshot(snapshot), sample)
    assert.equal(await page.locator('.inspector-resource-metrics').count(), 0)
    assert.equal(await page.locator('.mobile-service-list button').count(), count)
    assert.deepEqual(await page.evaluate(() => calls), { graph: 0, startup: 0, feeds: 0 })
    await page.evaluate(() => unmountMap())
  })
}

// Exercise the real App lifecycle, Process Map projection and metrics store.
// Transport callbacks are held explicitly; no backend or credentials are used.
const boundaryBundle = await buildVueComponentHarness(`
  import { createApp, h, ref, reactive, computed, watch, watchEffect, onMounted, onBeforeUnmount, nextTick, useId } from 'vue'
  import { createPinia } from 'pinia'
  import App from '~/app.vue'
  import ProcessMap from '~/pages/process-map.vue'
  import ServiceGraph from '~/components/ServiceGraph.vue'
  import { useMetricsStore } from '~/stores/metrics.js'
  import { useAuthStore } from '~/stores/auth.js'
  const state = new Map()
  const useState = (key, init) => { if (!state.has(key)) state.set(key, ref(init())); return state.get(key) }
  Object.assign(globalThis, { ref, computed, watch, watchEffect, onMounted, onBeforeUnmount, nextTick, useId, useState,
    useRoute: () => ({ path: '/process-map' }), useToast: () => ({ success(){}, warning(){}, error(){} }), useHead(){} })
  globalThis.boundaryCalls = { rest: [], feeds: [], refreshes: [], capabilities: 0 }
  const app = createApp(App)
  const pinia = createPinia()
  app.use(pinia)
  globalThis.boundaryStore = useMetricsStore(pinia)
  globalThis.boundaryAuth = useAuthStore()
  globalThis.boundaryUnmount = () => app.unmount()
  app.component('NuxtLayout', { setup: (_, { slots }) => () => h('main', slots.default?.()) })
  app.component('NuxtPage', { setup: () => () => h(ProcessMap) })
  app.component('ServiceGraph', ServiceGraph)
  for (const name of ['InfiniDyskMigrationNotice', 'InfiniDyskV2Notice']) app.component(name, { render: () => null })
  app.mount('#app')
`, { defines: { 'process.client': 'true', 'import.meta.client': 'true' }, modules: {
  '~/stores/processes.js': `export const useProcessesStore = () => ({ projectName: 'DUMB', processesLoaded: true, getProcessesList: [{ process_name: 'Service 00', config_key: 'plex', enabled: true }], getProcesses: async () => {} })`,
  '~/stores/status.js': `export const useStatusStore = () => ({ status: 'connected', statusByName: new Map(), statusForService: () => ({ status: 'running' }), resume(){}, disconnect(){} })`,
  '~/stores/auth.js': `import { reactive } from 'vue'; const auth = reactive({ isAuthEnabled: true, isAuthenticated: true, authMode: 'local', user: { username: 'operator' } }); export const useAuthStore = () => auth`,
  '~/stores/noticePreferences.js': `export const useNoticePreferencesStore = () => ({ ensureLoaded: async () => {} })`,
  '~/stores/startupHistoryPreferences.js': `export const useStartupHistoryPreferencesStore = () => ({ ensureLoaded: async () => {} })`,
  '~/composables/useAppearance.js': `export const useAppearance = () => ({ initAppearance(){}, receiveSharedTheme(){} })`,
  '~/components/InstallationBackupActivityBanner.vue': `export default { render: () => null }`,
  '~/components/StartupStatusBanner.vue': `export default { render: () => null }`,
  '~/components/NoticePreferencesStatus.vue': `export default { render: () => null }`,
  '~/services/useService.js': `export default () => ({ processService: { getDependencyGraph: async () => ({ nodes: [], edges: [] }), getStartupStatus: async () => ({ services: {} }) } })`,
  '~/helper/sharedFeed.js': `export function openFeed() {
    const feed = new EventTarget(); feed.readyState = 1; feed.close = () => { feed.readyState = 3; feed.dispatchEvent(new CloseEvent('close')) }
    boundaryCalls.feeds.push(feed); return feed
  }`,
  '@/services/auth': `export const refreshTokenForWebSocket = () => new Promise(resolve => boundaryCalls.refreshes.push(resolve))`,
  'axios': `export default { get(path) {
    if (path === '/api/metrics') return new Promise(resolve => boundaryCalls.rest.push(resolve))
    if (path === '/api/process/capabilities') boundaryCalls.capabilities++
    return Promise.resolve({ data: {} })
  } }`,
} })

test('App session event immediately rejects late REST/feed data and coalesces one authorized replacement', async t => {
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="app"></div>' }))
  await page.goto('http://fixture.invalid/process-map')
  await page.addScriptTag({ content: boundaryBundle, type: 'module' })
  await page.waitForFunction(() => window.boundaryCalls?.rest.length === 1 && boundaryCalls.capabilities >= 2)
  const sample = cpu => ({ timestamp: Date.now() / 1000 - 1, dumb_managed: [{ name: 'Service 00', cpu_percent: cpu, rss: 0 }] })
  const readout = page.locator('.inspector-resource-metrics')
  const initial = await page.evaluate(() => {
    const epoch = boundaryStore.snapshotEpoch
    window.dispatchEvent(new Event('dumb:session-change'))
    return { before: epoch, after: boundaryStore.snapshotEpoch, snapshot: boundaryStore.latestSnapshot, feeds: boundaryCalls.feeds.length }
  })
  assert.deepEqual(initial, { before: initial.before, after: initial.before + 1, snapshot: null, feeds: 0 })
  await page.evaluate(data => boundaryCalls.rest[0]({ data }), sample(99))
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 10)))
  assert.equal(await readout.count(), 0)
  assert.deepEqual(await page.evaluate(() => [boundaryCalls.rest.length, boundaryCalls.feeds.length]), [1, 0])
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.waitForFunction(() => boundaryCalls.rest.length === 2)
  await page.evaluate(data => boundaryCalls.rest[1]({ data }), sample(25))
  await readout.waitFor()
  assert.match(await readout.innerText(), /25\.0%/)
  assert.equal(await page.evaluate(() => boundaryCalls.feeds.length), 0)
  // Simulate a feed explicitly requested by Metrics; Map never requests one.
  const replacement = await page.evaluate(() => {
    boundaryStore.resume()
    const old = boundaryCalls.feeds[0]
    old.dispatchEvent(new Event('open'))
    const epoch = boundaryStore.snapshotEpoch
    window.dispatchEvent(new Event('dumb:session-change'))
    boundaryAuth.user = { username: 'other_operator' }
    return { before: epoch, after: boundaryStore.snapshotEpoch, snapshot: boundaryStore.latestSnapshot, feeds: boundaryCalls.feeds.length, closed: old.readyState }
  })
  assert.deepEqual(replacement, { before: replacement.before, after: replacement.before + 1, snapshot: null, feeds: 1, closed: 3 })
  await page.waitForFunction(() => boundaryCalls.feeds.length === 2)
  await page.evaluate(data => boundaryCalls.feeds[0].dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'snapshot', data }) })), sample(88))
  assert.equal(await page.evaluate(() => boundaryStore.latestSnapshot), null)
  await page.evaluate(data => {
    const current = boundaryCalls.feeds[1]
    current.dispatchEvent(new Event('open'))
    current.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'snapshot', data }) }))
  }, sample(31))
  await readout.waitFor()
  assert.match(await readout.innerText(), /31\.0%/)
  // A successful same-account token rotation during an asynchronous socket
  // refresh uses the event boundary, not a second reconnect from the callback.
  await page.evaluate(() => boundaryCalls.feeds[1].dispatchEvent(new CloseEvent('close', { code: 1008 })))
  await page.waitForFunction(() => boundaryCalls.refreshes.length === 1)
  assert.deepEqual(await page.evaluate(() => {
    window.dispatchEvent(new Event('dumb:session-change'))
    boundaryCalls.refreshes[0](true)
    return [boundaryCalls.feeds.length, boundaryStore.latestSnapshot]
  }), [2, null])
  await page.waitForFunction(() => boundaryCalls.feeds.length === 3)
  await page.evaluate(data => {
    const current = boundaryCalls.feeds[2]
    current.dispatchEvent(new Event('open'))
    current.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'snapshot', data }) }))
  }, sample(47))
  await readout.waitFor()
  assert.match(await readout.innerText(), /47\.0%/)
  assert.equal(await page.evaluate(() => boundaryCalls.feeds.length), 3)
  // A socket-triggered token refresh may complete after logout. Neither the old
  // callback nor a late notification may reopen the previous feed or data.
  await page.evaluate(() => boundaryCalls.feeds[2].dispatchEvent(new CloseEvent('close', { code: 1008 })))
  await page.waitForFunction(() => boundaryCalls.refreshes.length === 2)
  await page.evaluate(() => {
    window.dispatchEvent(new Event('dumb:session-change'))
    boundaryAuth.user = null
    boundaryAuth.isAuthenticated = false
  })
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 10)))
  await page.evaluate(data => {
    window.dispatchEvent(new Event('dumb:session-change'))
    boundaryCalls.refreshes[1](true)
    boundaryCalls.feeds[2].dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'snapshot', data }) }))
  }, sample(77))
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 10)))
  assert.equal(await readout.count(), 0)
  assert.deepEqual(await page.evaluate(() => [boundaryCalls.rest.length, boundaryCalls.feeds.length, boundaryStore.latestSnapshot]), [2, 3, null])
  assert.equal(await page.evaluate(() => {
    boundaryUnmount(); const epoch = boundaryStore.snapshotEpoch
    window.dispatchEvent(new Event('dumb:session-change'))
    return boundaryStore.snapshotEpoch === epoch
  }), true)
  assert.deepEqual(errors, [])
})
