import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { chromium } from 'playwright'
import { parse } from 'vue/compiler-sfc'
import { buildVueComponentHarness } from '../support/vueComponentHarness.mjs'

const source = await readFile(new URL('../../pages/process-map.vue', import.meta.url), 'utf8')
const styles = parse(source).descriptor.styles.map(style => style.content).join('\n')
const bundle = await buildVueComponentHarness(`
  import { createApp, ref, computed, reactive, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
  import ProcessMap from '~/pages/process-map.vue'
  Object.assign(globalThis, { ref, computed, watch, onMounted, onBeforeUnmount, nextTick })
  globalThis.requests = []
  globalThis.pendingInventoryLoads = []
  globalThis.fixtureProcessList = [
    { process_name: 'Seerr Main', config_key: 'seerr', enabled: true },
    { process_name: 'Plex Media Server', config_key: 'plex', enabled: true },
    { process_name: 'Archive', config_key: 'storage', enabled: false },
  ]
  const initiallyLoaded = window.processMapTestOptions?.processesLoaded ?? true
  globalThis.processMapProcesses = reactive({
    processesLoaded: initiallyLoaded,
    processesLoading: false,
    processesLoadError: false,
    processLoadCount: 0,
    processesList: initiallyLoaded ? globalThis.fixtureProcessList : [],
    get getProcessesList() { return this.processesList },
    async getProcesses() {
      this.processLoadCount += 1
      this.processesLoading = true
      this.processesLoadError = false
      if (window.deferNextInventory) {
        return new Promise(resolve => globalThis.pendingInventoryLoads.push(() => {
          this.processesList = globalThis.fixtureProcessList
          this.processesLoading = false
          this.processesLoaded = true
          resolve(this.processesList)
        }))
      }
      await Promise.resolve()
      this.processesList = globalThis.fixtureProcessList
      this.processesLoading = false
      this.processesLoaded = true
      return this.processesList
    },
  })
  globalThis.completeInventoryRefresh = () => globalThis.pendingInventoryLoads.shift()?.()
  globalThis.processMapStatus = reactive({
    status: 'connected',
    hasSnapshot: true,
    fallbackStatus: 'live',
    installationPaused: false,
    statusByName: new Map([
      ['Seerr Main', { status: 'running' }],
      ['Plex Media Server', { status: 'running' }],
      ['Archive', { status: 'stopped' }],
    ]),
    statusForService(service) { return this.statusByName.get(service?.process_name) || {} },
  })
  createApp(ProcessMap).mount('#app')
`, { modules: {
  '~/stores/processes.js': `export const useProcessesStore = () => globalThis.processMapProcesses`,
  '~/stores/status.js': `export const useStatusStore = () => globalThis.processMapStatus`,
  '~/services/useService.js': `export default () => ({ processService: {
    getDependencyGraph: name => new Promise((resolve, reject) => {
      globalThis.requests.push({ name, scope: 'all', resolve, reject })
    }),
    getDependencyGraphAll: scope => new Promise((resolve, reject) => {
      const request = { name: '__system__', scope, resolve, reject }
      globalThis.requests.push(request)
      if (window.processMapTestOptions?.globalGraph404) {
        queueMicrotask(() => reject({ response: { status: 404 }, message: 'Not Found' }))
      }
    }),
  } })`,
} })

const seerrGraph = {
  nodes: [{ id: 'Seerr Main' }, { id: 'Plex Media Server' }, { id: 'Remote provider' }],
  edges: [{ source: 'Seerr Main', target: 'Plex Media Server', strength: 'soft_linkage' }],
  updated_at: '2026-12-20T07:00:00Z',
}

const systemGraph = {
  nodes: [
    { id: 'Seerr Main', key: 'seerr', state: 'running' },
    { id: 'Plex Media Server', key: 'plex', state: 'running' },
    { id: 'Archive', key: 'storage', state: 'stopped' },
    { id: 'Remote provider', key: 'remote', state: 'idle' },
  ],
  edges: [
    { source: 'Seerr Main', target: 'Plex Media Server', strength: 'soft_linkage' },
    { source: 'Seerr Main', target: 'Archive', strength: 'hard_runtime' },
    { source: 'Plex Media Server', target: 'Remote provider', strength: 'hard_configured' },
  ],
  statuses: { 'Seerr Main': 'running', 'Plex Media Server': 'running' },
  updated_at: '2026-12-20T07:00:00Z',
}

async function respond(page, index, expectedName, graph) {
  await page.waitForFunction(i => Boolean(window.requests?.[i]), index)
  assert.equal(await page.evaluate(i => window.requests[i].name, index), expectedName)
  await page.evaluate(async ({ index, graph }) => {
    const request = window.requests[index]
    if (graph) request.resolve(graph)
    else request.reject(new Error('Unavailable'))
    await window.nextTick()
  }, { index, graph })
}

async function openMap(t, mobile = false, options = {}) {
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: mobile ? 375 : 1440, height: 900 }, hasTouch: mobile, reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(5000)
  await page.addInitScript(({ deferInventory, processesLoaded, globalGraph404, initialMapView }) => {
    window.deferNextInventory = deferInventory
    window.processMapTestOptions = { processesLoaded, globalGraph404 }
    if (initialMapView === 'map' || initialMapView === 'list') {
      window.localStorage.setItem('processMap.view', initialMapView)
    }
  }, {
    deferInventory: options.deferInventory === true,
    processesLoaded: options.processesLoaded ?? true,
    globalGraph404: options.globalGraph404 === true,
    initialMapView: options.initialMapView,
  })
  await page.route('**/*', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><style>*{box-sizing:border-box}body{margin:0}</style><div id="app"></div>',
  }))
  await page.goto('http://fixture.invalid/process-map')
  await page.addStyleTag({ content: styles })
  await page.addScriptTag({ content: bundle, type: 'module' })
  await page.waitForFunction(() => document.querySelector('.map-view-toggle')?.getAttribute('aria-busy') === 'false')
  if (options.deferInventory) return page
  await page.waitForFunction(() => window.requests?.length >= 1)
  if (options.globalGraph404) {
    await page.getByText(/does not support the full system map yet/).waitFor()
    await page.waitForFunction(() => window.requests?.length === 2)
    await respond(page, 1, 'Seerr Main', seerrGraph)
    return page
  }
  await respond(page, 0, '__system__', systemGraph)
  if (options.mode !== 'system') {
    await page.getByRole('button', { name: 'Focused service' }).click()
    await page.waitForFunction(() => window.requests?.length === 2)
    await respond(page, 1, 'Seerr Main', seerrGraph)
    await page.evaluate(() => { window.requests = [window.requests.at(-1)] })
  }
  await page.locator('.dependency-edge').first().waitFor({ state: 'attached' })
  return page
}

test('the whole map page can scroll on desktop and mobile', async t => {
  for (const mobile of [false, true]) {
    const page = await openMap(t, mobile)
    await page.evaluate(() => {
      document.body.style.minHeight = '1300px'
      document.documentElement.style.minHeight = '1300px'
    })
    const initial = await page.evaluate(() => scrollY)
    assert.ok(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight), 'the page content must extend beyond the viewport')
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
    assert.ok(await page.waitForFunction(y => scrollY > y, initial).then(() => true))
    assert.ok(await page.evaluate(() => scrollY + innerHeight >= document.documentElement.scrollHeight - 2))
  }
})

test('switching services clears old relationships during loading and failure, and retry replaces them', async t => {
  const page = await openMap(t)
  const plex = page.getByRole('button', { name: /^Plex Media Server/ })
  const edges = page.locator('.dependency-edge')
  const extra = page.getByRole('button', { name: /^Remote provider/ })
  const links = page.getByRole('list', { name: 'Visible relationships' })
  await extra.waitFor()
  assert.match(await links.textContent(), /Seerr Main\s*→\s*uses\s*Plex Media Server/)
  await plex.press('Enter')
  await page.getByText(/Resolving relationships for Plex/).waitFor()
  assert.equal(await plex.getAttribute('aria-pressed'), 'true')
  assert.equal(await links.count(), 0)
  assert.equal(await edges.count(), 0)
  assert.equal(await extra.count(), 0)
  await respond(page, 1, 'Plex Media Server', null)
  const retry = page.getByRole('button', { name: 'Retry' })
  await retry.waitFor()
  assert.equal(await links.count(), 0)
  assert.equal(await edges.count(), 0)
  assert.equal(await extra.count(), 0)
  await retry.click()
  await respond(page, 2, 'Plex Media Server', {
    nodes: [{ id: 'Plex Media Server' }, { id: 'Media storage' }],
    edges: [{ source: 'Plex Media Server', target: 'Media storage' }],
  })
  await page.getByRole('button', { name: /^Media storage/ }).waitFor()
  assert.match(await links.textContent(), /Plex Media Server\s*→\s*uses\s*Media storage/)
  assert.equal(await edges.count(), 1)
  assert.equal(await extra.count(), 0)
})

test('a late response cannot overwrite a selection restored from the cache with Space', async t => {
  const page = await openMap(t)
  await page.getByRole('button', { name: /^Plex Media Server/ }).click()
  await page.getByText(/Resolving relationships for Plex/).waitFor()
  const seerr = page.getByRole('button', { name: /^Seerr Main/ })
  await seerr.press('Space')
  await page.locator('.dependency-edge').waitFor({ state: 'attached' })
  await respond(page, 1, 'Plex Media Server', { nodes: [], edges: [] })
  assert.equal(await seerr.getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.dependency-edge').count(), 1)
  assert.equal(await page.locator('.inspector-title h2').innerText(), 'Seerr Main')
})

test('refreshes stale relationships when the page regains focus and keeps the last graph visible', async t => {
  const page = await openMap(t)
  const links = page.getByRole('list', { name: 'Visible relationships' })
  assert.match(await links.textContent(), /Seerr Main\s*→\s*uses\s*Plex Media Server/)
  await page.getByText(/^Links checked at /).waitFor()

  assert.equal(await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'))
    return window.requests.length
  }), 1)

  const baseTime = await page.evaluate(() => Date.now())
  await page.evaluate(now => {
    Date.now = () => now + 6 * 60 * 1000
    window.dispatchEvent(new Event('focus'))
  }, baseTime)

  await page.waitForFunction(() => window.requests.length === 2)
  await page.getByText(/Refreshing relationships for Seerr Main/).waitFor()
  assert.match(await links.textContent(), /Seerr Main\s*→\s*uses\s*Plex Media Server/)
  await respond(page, 1, 'Seerr Main', {
    nodes: [{ id: 'Seerr Main' }, { id: 'Archive' }],
    edges: [{ source: 'Seerr Main', target: 'Archive', strength: 'soft_linkage' }],
    updated_at: '2026-12-20T08:00:00Z',
  })

  await page.getByText(/Seerr Main\s*→\s*uses\s*Archive/).waitFor()
  assert.doesNotMatch(await links.textContent(), /Plex Media Server/)
  await page.getByText(/^Links checked at /).waitFor()
})

test('retries a failed stale relationship refresh when the page regains focus again', async t => {
  const page = await openMap(t)
  const links = page.getByRole('list', { name: 'Visible relationships' })
  const baseTime = await page.evaluate(() => Date.now())
  await page.evaluate(now => {
    Date.now = () => now + 6 * 60 * 1000
    window.dispatchEvent(new Event('focus'))
  }, baseTime)

  await page.waitForFunction(() => window.requests.length === 2)
  await respond(page, 1, 'Seerr Main', null)
  await page.getByText(/Could not refresh links/).waitFor()
  assert.match(await links.textContent(), /Seerr Main\s*→\s*uses\s*Plex Media Server/)

  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.waitForFunction(() => window.requests.length === 3)
  await respond(page, 2, 'Seerr Main', {
    nodes: [{ id: 'Seerr Main' }, { id: 'Archive' }],
    edges: [{ source: 'Seerr Main', target: 'Archive', strength: 'soft_linkage' }],
    updated_at: '2026-12-20T08:00:00Z',
  })
  await page.getByText(/Seerr Main\s*→\s*uses\s*Archive/).waitFor()
})

test('shows initial inventory loading and enables a manual inventory refresh when ready', async t => {
  const page = await openMap(t, false, { deferInventory: true, processesLoaded: false })
  await page.getByText('Loading the service inventory.').waitFor()
  const loadingButton = page.getByRole('button', { name: 'Loading services…' })
  assert.equal(await loadingButton.isDisabled(), true)
  assert.equal(await page.locator('.summary-cell:first-child .summary-number').innerText(), '0')
  assert.equal(await page.getByText('No services are configured yet.').count(), 0)

  await page.evaluate(() => window.completeInventoryRefresh())
  await page.waitForFunction(() => window.requests?.length === 1)
  await respond(page, 0, '__system__', systemGraph)
  assert.equal(await page.getByRole('button', { name: 'Refresh inventory' }).isEnabled(), true)
  assert.equal(await page.getByRole('button', { name: /^Seerr Main/ }).count(), 1)
})

test('System is the primary view and renders all dependency edges from the aggregate graph', async t => {
  const page = await openMap(t, false, { mode: 'system' })
  assert.equal(await page.locator('.process-map-svg').isVisible(), true)
  assert.equal(await page.locator('.mobile-service-list').isVisible(), false)
  assert.equal(await page.getByRole('button', { name: 'System', exact: true }).getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByRole('button', { name: 'Focused service' }).getAttribute('aria-pressed'), 'false')
  assert.equal(await page.evaluate(() => window.requests[0].scope), 'all')
  assert.equal(await page.locator('.dependency-edge').count(), 3)
  assert.match((await page.locator('.map-freshness').innerText()).trim(), /^Snapshot is fresh; received by this browser at /)

  await page.getByRole('button', { name: /^Plex Media Server/ }).click()
  assert.equal(await page.locator('.dependency-edge').count(), 3)
  assert.match(await page.getByRole('list', { name: 'Visible relationships' }).textContent(), /Plex Media Server\s*→\s*uses\s*Remote provider/)
  assert.equal(await page.evaluate(() => window.requests.length), 1)
})

test('desktop Map/List view is keyboard accessible and preserves selection and filters', async t => {
  const page = await openMap(t)
  const filter = page.getByRole('searchbox', { name: 'Filter services' })
  const list = page.locator('.mobile-service-list')
  const mapToggle = page.getByRole('button', { name: 'Relationship map' })
  const listToggle = page.getByRole('button', { name: 'Service list' })

  assert.equal(await page.locator('.process-map-svg').isVisible(), true)
  assert.equal(await list.isVisible(), false)
  assert.equal(await page.evaluate(() => window.localStorage.getItem('processMap.view')), null)
  await listToggle.press('Enter')
  assert.equal(await listToggle.getAttribute('aria-pressed'), 'true')
  assert.equal(await page.evaluate(() => window.localStorage.getItem('processMap.view')), 'list')
  assert.equal(await page.locator('.process-map-svg').isVisible(), false)
  assert.equal(await list.isVisible(), true)
  assert.deepEqual(await list.locator('strong').allTextContents(), ['Archive', 'Plex Media Server', 'Remote provider', 'Seerr Main'])

  await filter.fill('plex')
  await list.getByRole('button', { name: /^Plex Media Server/ }).click()
  assert.equal(await page.locator('.inspector-title h2').innerText(), 'Plex Media Server')
  assert.equal(await list.locator('button').count(), 1)
  await mapToggle.press('Space')
  assert.equal(await mapToggle.getAttribute('aria-pressed'), 'true')
  assert.equal(await page.evaluate(() => window.localStorage.getItem('processMap.view')), 'map')
  assert.equal(await page.locator('.process-map-svg').isVisible(), true)
  assert.equal(await list.isVisible(), false)
  assert.equal(await filter.inputValue(), 'plex')
  assert.equal(await page.locator('.service-node').count(), 1)
  assert.match(await page.getByRole('button', { name: /^Plex Media Server/ }).getAttribute('aria-pressed'), /true/)
})

test('restores a saved Map/List preference on desktop', async t => {
  const page = await openMap(t, false, { initialMapView: 'list' })

  assert.equal(await page.locator('.process-map-svg').isVisible(), false)
  assert.equal(await page.locator('.mobile-service-list').isVisible(), true)
  await page.getByRole('button', { name: 'Relationship map' }).press('Enter')
  assert.equal(await page.locator('.process-map-svg').isVisible(), true)
  assert.equal(await page.evaluate(() => window.localStorage.getItem('processMap.view')), 'map')
})

test('system-map header explains refresh progress and retained data after a failed refresh', async t => {
  const page = await openMap(t, false, { mode: 'system' })

  await page.getByRole('button', { name: 'Refresh system map' }).click()
  assert.match((await page.locator('.map-freshness').innerText()).trim(), /^Refreshing the system map; showing the snapshot received by this browser at /)
  await respond(page, 1, '__system__', null)
  assert.match((await page.locator('.map-freshness').innerText()).trim(), /^Refresh failed; showing the snapshot received by this browser at /)
  assert.match(await page.locator('.map-message.map-error').innerText(), /last loaded network/)
})

test('falls back to focused service relationships when the aggregate endpoint returns 404', async t => {
  const page = await openMap(t, false, { globalGraph404: true, mode: 'system' })
  await page.getByText(/does not support the full system map yet/).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Focused service' }).getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByRole('button', { name: 'System', exact: true }).getAttribute('aria-pressed'), 'false')
  assert.equal(await page.locator('.dependency-edge').count(), 1)
  assert.match(await page.getByRole('list', { name: 'Visible relationships' }).textContent(), /Seerr Main\s*→\s*uses\s*Plex Media Server/)
  assert.equal(await page.getByRole('button', { name: 'Retry System view' }).isVisible(), true)
})

test('manual inventory refresh keeps the last loaded services visible while loading', async t => {
  const page = await openMap(t)
  await page.evaluate(() => { window.deferNextInventory = true })

  await page.getByRole('button', { name: 'Refresh inventory' }).click()
  await page.getByText('Refreshing the service inventory; the last loaded list remains visible.').waitFor()
  const loadingButton = page.getByRole('button', { name: 'Refreshing services…' })
  assert.equal(await loadingButton.isDisabled(), true)
  assert.equal(await page.locator('.service-node').count(), 4)
  assert.equal(await page.evaluate(() => window.processMapProcesses.processLoadCount), 2)

  await page.evaluate(() => window.completeInventoryRefresh())
  assert.equal(await page.getByRole('button', { name: 'Refresh inventory' }).isEnabled(), true)
  assert.equal(await page.locator('.service-node').count(), 4)
})

test('marks retained service status as stale when live updates disconnect', async t => {
  const page = await openMap(t)
  await page.evaluate(() => Object.assign(window.processMapStatus, {
    status: 'connecting',
    hasSnapshot: false,
    fallbackStatus: 'waiting',
  }))

  await page.getByText('Reconnecting to live status; showing last-known statuses that may be stale.').waitFor()
  await page.evaluate(() => Object.assign(window.processMapStatus, {
    status: 'disconnected',
    hasSnapshot: false,
    fallbackStatus: 'error',
  }))

  await page.getByText('Live status unavailable; showing last-known statuses, which may be stale.').waitFor()
  assert.match(await page.getByRole('button', { name: /^Seerr Main/ }).getAttribute('aria-label'), /Running/)
  assert.equal(await page.locator('.summary-running .summary-number').innerText(), '2')
})

test('explains when a filter hides the selected service and can clear filters', async t => {
  const page = await openMap(t)
  const filter = page.getByRole('searchbox', { name: 'Filter services' })
  await filter.fill('plex')

  await page.getByText('Seerr Main is hidden by the current filters.').waitFor()
  assert.equal(await page.locator('.service-node').count(), 1)
  assert.equal(await page.locator('.inspector-title h2').innerText(), 'Seerr Main')
  await page.getByRole('button', { name: 'Clear filters' }).click()
  assert.equal(await filter.inputValue(), '')
  assert.equal(await page.getByText('Seerr Main is hidden by the current filters.').count(), 0)
  assert.equal(await page.locator('.service-node').count(), 4)
})

test('mobile list supports filtering, empty results and touch selection', async t => {
  const page = await openMap(t, true)
  assert.equal(await page.locator('.process-map-svg').isVisible(), false)
  const list = page.locator('.mobile-service-list')
  await list.waitFor()
  await page.getByRole('button', { name: 'Relationship map' }).click()
  assert.equal(await page.locator('.process-map-svg').isVisible(), true)
  assert.equal(await list.isVisible(), false)
  await page.getByRole('button', { name: 'Service list' }).click()
  assert.equal(await page.locator('.process-map-svg').isVisible(), false)
  assert.equal(await list.isVisible(), true)
  const filter = page.getByRole('searchbox', { name: 'Filter services' })
  await filter.fill('STORAGE')
  assert.equal(await page.locator('.inspector-links').count(), 0)
  assert.deepEqual(await list.locator('strong').allTextContents(), ['Archive'])
  assert.equal(await page.locator('.dependency-edge').count(), 0)
  await page.getByRole('checkbox', { name: 'Show disabled' }).uncheck()
  await page.getByText('No services match the current filters.').waitFor()
  await filter.clear()
  assert.equal(await page.locator('.inspector-links').isVisible(), true)
  assert.equal(await list.locator('button').count(), 3)
  assert.equal(await page.locator('.dependency-edge').count(), 1)
  await list.getByRole('button', { name: /^Plex Media Server/ }).tap()
  await respond(page, 1, 'Plex Media Server', { nodes: [], edges: [] })
  assert.equal(await page.locator('.inspector-title h2').innerText(), 'Plex Media Server')
  assert.equal(await list.locator('[aria-pressed=true] strong').innerText(), 'Plex Media Server')
})
