import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { compileStyle, parse } from 'vue/compiler-sfc'
import { buildVueComponentHarness } from '../support/vueComponentHarness.mjs'

async function scopedStyles(path, id) {
  const file = new URL(path, import.meta.url)
  const filename = file.pathname
  const { descriptor } = parse(await readFile(file, 'utf8'), { filename })
  const compiled = compileStyle({
    source: descriptor.styles.map(style => style.content).join('\n'),
    filename, id, scoped: true,
  })
  if (compiled.errors.length) throw compiled.errors[0]
  return compiled.code
}
const componentScope = 'process-map-fixture'
const graphScope = 'service-graph-fixture'
const orbitaScope = 'orbita-fixture'
const atmosphereScope = 'atmosphere-fixture'
const historyScope = 'history-fixture'
const styles = [
  await scopedStyles('../../pages/process-map.vue', componentScope),
  await scopedStyles('../../components/ServiceGraph.vue', graphScope),
  await scopedStyles('../../components/DumbOrbita.vue', orbitaScope),
  await scopedStyles('../../components/OrbitaAtmosphere.vue', atmosphereScope),
  await scopedStyles('../../components/OrbitaFlightRecorder.vue', historyScope),
].join('\n')
const targetNames = ['Seerr Main', 'Plex Media Server', 'Archive']
const defaultServices = [
  { process_name: 'Seerr Main', config_key: 'seerr', enabled: true },
  { process_name: 'Plex Media Server', config_key: 'plex', enabled: true },
  { process_name: 'Archive', config_key: 'storage', enabled: true },
]
const bundle = await buildVueComponentHarness(`
  import { createApp, ref, computed, watch, onMounted, onBeforeUnmount, nextTick, useId } from 'vue'
  import ProcessMap from '~/pages/process-map.vue'
  import ServiceGraph from '~/components/ServiceGraph.vue'
  import DumbOrbita from '~/components/DumbOrbita.vue'
  import OrbitaAtmosphere from '~/components/OrbitaAtmosphere.vue'
  import OrbitaFlightRecorder from '~/components/OrbitaFlightRecorder.vue'
  Object.assign(globalThis, { ref, computed, watch, onMounted, onBeforeUnmount, nextTick, useId })
  globalThis.requests = []
  globalThis.aggregateRequests = []
  globalThis.startupRequests = 0
  globalThis.navigations = []
  globalThis.navigateTo = target => { globalThis.navigations.push(target) }
  // Apply the fixture's scoped styles to dynamic elements, including the tooltip.
  ProcessMap.__scopeId = 'data-v-${componentScope}'
  ServiceGraph.__scopeId = 'data-v-${graphScope}'
  DumbOrbita.__scopeId = 'data-v-${orbitaScope}'
  OrbitaAtmosphere.__scopeId = 'data-v-${atmosphereScope}'
  OrbitaFlightRecorder.__scopeId = 'data-v-${historyScope}'
  const app = createApp(ProcessMap)
  app.component('ServiceGraph', ServiceGraph)
  app.mount('#app')
`, { modules: {
  '~/stores/processes.js': `export const useProcessesStore = () => ({
    processesLoaded: true,
    getProcesses: async () => {},
    getProcessesList: globalThis.mapServices || ${JSON.stringify(defaultServices)},
  })`,
  '~/stores/status.js': `export const useStatusStore = () => {
    const services = globalThis.mapServices || ${JSON.stringify(defaultServices)}
    const statusByName = globalThis.ref(new Map(services.map(service=>[service.process_name,{status:service.enabled?'running':'stopped',observed:Date.now()}]))).value
    globalThis.fixtureStatus = statusByName
    return { status:'connected', statusByName, statusForService:service=>statusByName.get(service.process_name) || {status: 'unknown'} }
  }`,
  '~/services/useService.js': `export default () => ({ processService: {
    getDependencyGraph: (name, scope, { signal } = {}) => new Promise((resolve, reject) => {
      const request = { name, scope, signal, resolve, reject }
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      globalThis.requests.push(request)
    }),
    ...(globalThis.mapAggregateSupported ? { getDependencyGraphAll: (scope, { signal } = {}) => new Promise((resolve, reject) => {
      const request = { scope, signal, resolve, reject }
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      globalThis.aggregateRequests.push(request)
    }) } : {}),
    getStartupStatus: async () => { globalThis.startupRequests++; return { services: {} } },
  } })`,
} })

const seerrGraph = {
  nodes: [{ id: 'Seerr Main' }, { id: 'Plex Media Server' }, { id: 'Remote provider' }],
  edges: [{ source: 'Seerr Main', target: 'Plex Media Server', strength: 'soft_linkage', signals: ['documented_integration'] }],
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

async function respondAggregate(page, index, graph, status = null) {
  await page.waitForFunction(i => Boolean(window.aggregateRequests?.[i]), index)
  await page.evaluate(({ index, graph, status }) => {
    const request = window.aggregateRequests[index]
    if (status) {
      const error = new Error(`HTTP ${status}`)
      error.response = { status }
      request.reject(error)
    } else request.resolve(graph)
    return window.nextTick()
  }, { index, graph, status })
}

async function respondBatch(page, start, graphFor = () => ({ nodes: [], edges: [] })) {
  for (let offset = 0; offset < targetNames.length; offset += 1) {
    await respond(page, start + offset, targetNames[offset], graphFor(targetNames[offset]))
  }
}

async function respondInventory(page, services, graphFor = () => ({ nodes: [], edges: [] })) {
  for (let index = 0; index < services.length; index += 1) {
    await respond(page, index, services[index].process_name, graphFor(services[index].process_name))
  }
}

async function openMap(t, mobile = false, options = {}) {
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: mobile ? 375 : 1440, height: 900 }, hasTouch: mobile, reducedMotion: 'reduce',
  })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text()) })
  page.setDefaultTimeout(5000)
  await page.route('**/*', async route => {
    const pathname = new URL(route.request().url()).pathname
    if (/^\/images\/(?:dumb-logo\.png|orbita-core\.png|service-logos\/[a-z0-9._-]+\.(?:png|svg))$/i.test(pathname)) {
      try {
        const body = await readFile(new URL(`../../public${decodeURIComponent(pathname)}`, import.meta.url))
        const contentType = pathname.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : 'image/png'
        await route.fulfill({ body, contentType })
        return
      } catch {
        await route.fulfill({ status: 404, body: 'Fixture image not found' })
        return
      }
    }
    await route.fulfill({
      contentType: 'text/html', body: '<!doctype html><style>*{box-sizing:border-box}body{margin:0}#fixture-sidebar{position:fixed;inset:0 auto 0 0;width:0;background:#111827}#app{width:100%;min-width:0}body.sidebar-expanded #fixture-sidebar{width:220px}body.sidebar-expanded #app{width:calc(100% - 220px);margin-left:220px}body.sidebar-collapsed #fixture-sidebar{width:72px}body.sidebar-collapsed #app{width:calc(100% - 72px);margin-left:72px}</style><aside id="fixture-sidebar" aria-label="Fixture sidebar"></aside><div id="app"></div>',
    })
  })
  await page.goto('http://fixture.invalid/process-map')
  await page.evaluate(({ services, minimal, theme, sidebarState, legacyMapView, aggregateSupported }) => {
    if (services) globalThis.mapServices = services
    globalThis.mapAggregateSupported = aggregateSupported
    if (minimal) localStorage.setItem('dumb.minimalMode', 'true')
    if (theme) document.documentElement.dataset.appearanceTheme = theme
    if (sidebarState) document.body.classList.add(`sidebar-${sidebarState}`)
    if (legacyMapView) localStorage.setItem('processMap.view', legacyMapView)
  }, { services: options.services || null, minimal: Boolean(options.minimal), theme: options.theme || null, sidebarState: options.sidebarState || null, legacyMapView: options.legacyMapView || null, aggregateSupported: Boolean(options.aggregateSupported) })
  await page.addScriptTag({ content: bundle, type: 'module' })
  await page.waitForSelector('.process-map-page')
  await page.addStyleTag({ content: styles })
  if (options.minimal) return page
  const services = (options.services || defaultServices).filter(s => s.enabled)
  const firstBatchSize = Math.min(4, services.length)
  if (options.aggregateSupported) {
    await page.waitForFunction(() => window.aggregateRequests?.length > 0).catch(error => {
      throw new Error(`${error.message}; page errors: ${pageErrors.join(' | ') || 'none'}`)
    })
    if (options.leaveRequestsPending) return page
    await respondAggregate(page, 0, options.aggregateUnavailable ? null : (options.aggregateGraph || seerrGraph), options.aggregateUnavailable || null)
    if (options.aggregateUnavailable) {
      await page.waitForFunction(expected => window.requests?.length >= expected, firstBatchSize)
      await respondInventory(page, services, options.graphFor || (name => name === 'Seerr Main' ? seerrGraph : { nodes: [], edges: [] }))
    }
  } else {
    await page.waitForFunction(expected => window.requests?.length >= expected, firstBatchSize).catch(error => {
      throw new Error(`${error.message}; page errors: ${pageErrors.join(' | ') || 'none'}`)
    })
    if (options.leaveRequestsPending) return page
    await respondInventory(page, services, options.graphFor || (name => name === 'Seerr Main' ? seerrGraph : { nodes: [], edges: [] }))
  }
  if (services.length) await page.locator('.inspector-metrics').waitFor({ state: 'attached' })
  return page
}

test('migrates a saved Map/List choice into the Dashboard default view setting', async t => {
  const page = await openMap(t, false, { legacyMapView: 'list' })

  assert.equal(await page.locator('.process-map-svg').isVisible(), false)
  assert.equal(await page.locator('.mobile-service-list').isVisible(), true)
  assert.equal(await page.evaluate(() => localStorage.getItem('dashboard.defaultMapView')), 'list')
})

test('uses one aggregate dependency request when DUMB supports it', async t => {
  const services = createInventory(43).map(service => ({ ...service, enabled: true }))
  services[0] = { process_name: 'Seerr Main', config_key: 'seerr', enabled: true }
  services[1] = { process_name: 'Plex Media Server', config_key: 'plex', enabled: true }
  const page = await openMap(t, false, { aggregateSupported: true, services })

  assert.equal(await page.evaluate(() => window.aggregateRequests.length), 1)
  assert.equal(await page.evaluate(() => window.requests.length), 0)
  assert.equal(await page.evaluate(() => window.startupRequests), 1)
  assert.match(await page.getByRole('list', { name: 'Visible relationships' }).innerText(), /Seerr Main\s*→\s*provides to\s*Plex Media Server/)

  await page.locator('details.map-details').evaluate(details => { details.open = true })
  const diagnostics = await page.locator('.map-diagnostics').innerText()
  assert.match(diagnostics, /43\/43 services checked/)
  assert.match(diagnostics, /2 map API calls/)
})

for (const status of [404, 405]) test(`falls back to per-service graphs only for unsupported aggregate HTTP ${status}`, async t => {
  const page = await openMap(t, false, { aggregateSupported: true, aggregateUnavailable: status })

  assert.equal(await page.evaluate(() => window.aggregateRequests.length), 1)
  assert.equal(await page.evaluate(() => window.requests.length), 3)
  assert.equal(await page.evaluate(() => window.startupRequests), 1)
  assert.match(await page.getByRole('list', { name: 'Visible relationships' }).innerText(), /Seerr Main\s*→\s*provides to\s*Plex Media Server/)
  assert.equal(await page.locator('[role="alert"]').count(), 0)
  await page.locator('details.map-details').evaluate(details => { details.open = true })
  assert.match(await page.locator('.map-diagnostics').innerText(), /1 legacy fallbacks/)
})

test('minimal mode cancels an aggregate relationship request', async t => {
  const page = await openMap(t, false, { aggregateSupported: true, leaveRequestsPending: true })
  const setMinimalPreference = enabled => page.evaluate(value => {
    const key = 'dumb.minimalMode'
    const oldValue = localStorage.getItem(key)
    const newValue = JSON.stringify(value)
    localStorage.setItem(key, newValue)
    window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue, storageArea: localStorage, url: location.href }))
  }, enabled)

  await setMinimalPreference(true)
  await page.locator('.mobile-service-list').waitFor({ state: 'visible' })
  assert.equal(await page.evaluate(() => window.aggregateRequests[0].signal.aborted), true)
  assert.equal(await page.evaluate(() => window.requests.length), 0)
})

for (const status of [403, 429, 500]) test(`does not fan out per-service requests after aggregate HTTP ${status}`, async t => {
  const page = await openMap(t, false, { aggregateSupported: true, leaveRequestsPending: true })

  await respondAggregate(page, 0, null, status)
  await page.locator('.map-error').waitFor()

  assert.match(await page.locator('.map-error').innerText(), /Dependencies could not be loaded/)
  assert.equal(await page.evaluate(() => window.requests.length), 0)
})

async function applyScreenshotStyles(page) {
  if (!process.env.DUMB_MAP_GLOBAL_CSS_PATH) return
  const globalStyles = await readFile(process.env.DUMB_MAP_GLOBAL_CSS_PATH, 'utf8')
  const fontPath = process.env.DUMB_MAP_SYMBOL_FONT_PATH
  const fontFace = fontPath
    ? `@font-face{font-family:"Material Symbols Rounded";font-style:normal;font-weight:400;font-display:block;src:url(data:font/woff2;base64,${(await readFile(fontPath)).toString('base64')}) format("woff2")}`
    : ''
  await page.addStyleTag({ content: globalStyles + fontFace })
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
    const scrollPosition = await page.evaluate(() => {
      const maxScroll = document.documentElement.scrollHeight - innerHeight
      scrollTo({ top: maxScroll, behavior: 'instant' })
      return { maxScroll, scrollY }
    })
    assert.ok(scrollPosition.maxScroll > initial, 'the page must have a scrollable range')
    assert.ok(Math.abs(scrollPosition.scrollY - scrollPosition.maxScroll) <= 2, 'the page should scroll to its bottom without relying on smooth-scroll timing')
  }
})

const serviceRoute = serviceId => ({ name: 'services-serviceId', params: { serviceId } })

test('Enter opens a configured service but graph-only providers stay in the inspector', async t => {
  const page = await openMap(t)
  const plex = page.getByRole('button', { name: /^Plex Media Server/ })
  const edges = page.locator('.dependency-edge')
  const extra = page.getByRole('button', { name: /^Remote provider/ })
  const links = page.getByRole('list', { name: 'Visible relationships' })
  await extra.waitFor()
  assert.match(await links.textContent(), /Seerr Main\s*→\s*provides to\s*Plex Media Server/)
  await plex.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.navigations), [serviceRoute('Plex Media Server')])
  assert.equal(await plex.getAttribute('aria-pressed'), 'true')
  assert.match(await links.textContent(), /Seerr Main\s*→\s*provides to\s*Plex Media Server/)
  assert.equal(await edges.count(), 1)
  assert.equal(await extra.count(), 1)
  await extra.click()
  await extra.press('Enter')
  assert.equal(await page.locator('.inspector-title h2').innerText(), 'Remote provider')
  assert.equal(await page.locator('.open-service-button').count(), 0)
  assert.deepEqual(await page.evaluate(() => window.navigations), [serviceRoute('Plex Media Server')])
  assert.equal(await edges.count(), 0)
  await page.getByLabel('All paths').check()
  assert.equal(await edges.count(), 1)
  assert.equal(await page.evaluate(() => window.requests.length), 3)
})

test('click opens the service and Space inspects another without losing the shared graph', async t => {
  const page = await openMap(t)
  await page.getByRole('button', { name: /^Plex Media Server/ }).click()
  assert.deepEqual(await page.evaluate(() => window.navigations), [serviceRoute('Plex Media Server')])
  const seerr = page.locator('.service-node[aria-label^="Seerr Main"]')
  await seerr.press('Space')
  await page.locator('.dependency-edge').waitFor({ state: 'attached' })
  assert.equal(await seerr.getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.dependency-edge').count(), 1)
  assert.equal(await page.locator('.inspector-title h2').innerText(), 'Seerr Main')
  assert.deepEqual(await page.evaluate(() => window.navigations), [serviceRoute('Plex Media Server')])
  assert.equal(await page.evaluate(() => window.requests.length), 3)
})

async function checkTooltip(page, patterns) {
  const tooltip = page.locator('.map-tooltip[role="tooltip"]')
  await tooltip.waitFor()
  const content = await tooltip.innerText()
  for (const pattern of patterns) assert.match(content, pattern)
  await page.waitForFunction(() => {
    const tip = document.querySelector('.map-tooltip[role="tooltip"]')
    if (!tip) return false
    const box = tip.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0
      && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1
      && tip.scrollWidth <= tip.clientWidth + 1
  })
  await page.keyboard.press('Escape')
  await tooltip.waitFor({ state: 'hidden' })
}

test('hover and focus explain services and directed links without navigating or reloading', async t => {
  const page = await openMap(t)
  const node = page.locator('.service-node[aria-label^="Plex Media Server"]')
  const edge = page.locator('path.edge-hit')
  const serviceDetails = [/Plex Media Server/, /Running/i, /Media & playback/i]
  const linkDetails = [
    /Seerr Main[\s\S]*Plex Media Server/, /optional/i, /documented integration/i,
    /Endpoint states.*Running.*Running/i, /Snapshot.*\d{1,2}:\d{2}/i,
  ]
  await node.hover()
  await checkTooltip(page, serviceDetails)
  await page.mouse.move(0, 0)
  await node.focus()
  await checkTooltip(page, serviceDetails)

  // The bounding box center of a bent SVG path can miss its stroke entirely.
  await edge.scrollIntoViewIfNeeded()
  const point = await edge.evaluate(path => {
    const { x, y } = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM())
    return { x, y }
  })
  await page.mouse.move(point.x, point.y)
  await page.waitForFunction(() => (
    document.querySelector('path.edge-hit')?.getAttribute('aria-describedby') === 'map-preview'
  ))
  await checkTooltip(page, linkDetails)
  await page.mouse.move(0, 0)
  await edge.focus()
  await checkTooltip(page, linkDetails)
  assert.deepEqual(await page.evaluate(() => window.navigations), [])
  assert.equal(await page.evaluate(() => window.requests.length), 3)
  assert.equal(await page.evaluate(() => window.startupRequests), 1)
})

test('a narrow screen keeps the full service name in the tooltip and opens the original process identifier', async t => {
  const processName = 'CLI Debrid ' + 'Archive'.repeat(9)
  const services = [{ process_name: processName, config_key: 'cli_debrid', enabled: true }]
  const page = await openMap(t, true, { services })
  await page.setViewportSize({ width: 320, height: 480 })
  const node = page.locator('.service-node')
  await node.evaluate(element => element.scrollIntoView({ block: 'center' }))
  await node.hover()
  await checkTooltip(page, [new RegExp('Clyde ' + 'Archive'.repeat(9))])
  await node.click()
  assert.deepEqual(await page.evaluate(() => window.navigations), [serviceRoute(processName)])
  assert.equal(await page.evaluate(() => window.requests.length), 1)
})

test('refreshes stale relationships when the page regains focus and keeps the last graph visible', async t => {
  const page = await openMap(t)
  assert.match(await page.locator('.map-freshness').innerText(), /^Snapshot is fresh; received at /)
  await page.getByLabel('Show disabled', { exact: true }).check()
  const links = page.getByRole('list', { name: 'Visible relationships' })
  assert.match(await links.textContent(), /Seerr Main\s*→\s*provides to\s*Plex Media Server/)
  await page.getByText(/^Links checked at /).waitFor()

  assert.equal(await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'))
    return window.requests.length
  }), 3)

  const baseTime = await page.evaluate(() => Date.now())
  await page.evaluate(now => {
    Date.now = () => now + 6 * 60 * 1000
    window.dispatchEvent(new Event('focus'))
  }, baseTime)

  await page.waitForFunction(() => window.requests.length === 6)
  await page.getByText(/Refreshing real links/).waitFor()
  assert.match(await links.textContent(), /Seerr Main\s*→\s*provides to\s*Plex Media Server/)
  await respondBatch(page, 3, name => name === 'Seerr Main' ? {
    nodes: [{ id: 'Seerr Main' }, { id: 'Archive' }],
    edges: [{ source: 'Seerr Main', target: 'Archive', strength: 'soft_linkage' }],
    updated_at: '2026-12-20T08:00:00Z',
  } : { nodes: [], edges: [] })

  await page.getByText(/Seerr Main\s*→\s*provides to\s*Archive/).waitFor()
  assert.doesNotMatch(await links.textContent(), /Plex Media Server/)
  await page.getByText(/^Links checked at /).waitFor()
})

test('retries a failed stale relationship refresh when the page regains focus again', async t => {
  const page = await openMap(t)
  await page.getByLabel('Show disabled', { exact: true }).check()
  const links = page.getByRole('list', { name: 'Visible relationships' })
  const baseTime = await page.evaluate(() => Date.now())
  await page.evaluate(now => {
    Date.now = () => now + 6 * 60 * 1000
    window.dispatchEvent(new Event('focus'))
  }, baseTime)

  await page.waitForFunction(() => window.requests.length === 6)
  await respond(page, 3, 'Seerr Main', null)
  await respond(page, 4, 'Plex Media Server', { nodes: [], edges: [] })
  await respond(page, 5, 'Archive', { nodes: [], edges: [] })
  await page.getByText(/last complete graph remains visible/).waitFor()
  assert.match(await links.textContent(), /Seerr Main\s*→\s*provides to\s*Plex Media Server/)
  assert.match(await page.locator('.map-freshness').innerText(), /^Refresh failed; showing the snapshot received at /)

  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.waitForFunction(() => window.requests.length === 9)
  await respondBatch(page, 6, name => name === 'Seerr Main' ? {
    nodes: [{ id: 'Seerr Main' }, { id: 'Archive' }],
    edges: [{ source: 'Seerr Main', target: 'Archive', strength: 'soft_linkage' }],
    updated_at: '2026-12-20T08:00:00Z',
  } : { nodes: [], edges: [] })
  await page.getByText(/Seerr Main\s*→\s*provides to\s*Archive/).waitFor()
})

test('mobile list supports filtering, empty results and touch selection', async t => {
  const page = await openMap(t, true, { services: defaultServices.map(s => ({ ...s, enabled: s.process_name !== 'Archive' })) })
  const list = page.locator('.mobile-service-list')
  await page.getByRole('button', { name: 'Service list' }).click()
  assert.equal(await page.locator('.process-map-svg').isVisible(), false)
  assert.equal(await list.isVisible(), true)
  await page.getByRole('button', { name: 'Family map' }).click()
  assert.equal(await page.locator('.process-map-svg').isVisible(), true)
  assert.equal(await list.isVisible(), false)
  await page.getByRole('button', { name: 'Service list' }).click()
  assert.equal(await page.locator('.process-map-svg').isVisible(), false)
  assert.equal(await list.isVisible(), true)
  const filter = page.getByRole('searchbox', { name: 'Filter services' })
  await page.getByLabel('Show disabled', { exact: true }).check()
  await filter.fill('STORAGE')
  assert.equal(await page.locator('.inspector-links').count(), 0)
  assert.deepEqual(await list.locator('strong').allTextContents(), ['Archive'])
  assert.equal(await page.locator('.dependency-edge').count(), 0)
  await page.getByRole('checkbox', { name: 'Show disabled' }).uncheck()
  await page.getByText('No services match the current filters.').waitFor()
  await filter.clear()
  assert.equal(await page.locator('.inspector-links').isVisible(), true)
  assert.equal(await list.locator('button').count(), 3)
  assert.equal(await page.locator('.dependency-edge').count(), 0, 'the hidden topology is not mounted while the list view is selected')
  await list.getByRole('button', { name: /^Plex Media Server/ }).tap()
  assert.deepEqual(await page.evaluate(() => window.navigations), [serviceRoute('Plex Media Server')])
  assert.equal(await page.locator('.inspector-title h2').innerText(), 'Plex Media Server')
  assert.equal(await list.locator('[aria-pressed=true] strong').innerText(), 'Plex Media Server')
  await page.getByRole('checkbox', { name: 'Inspect only' }).tap()
  await list.getByRole('button', { name: /^Seerr Main/ }).tap()
  assert.equal(await page.locator('.inspector-title h2').innerText(), 'Seerr Main')
  assert.deepEqual(await page.evaluate(() => window.navigations), [serviceRoute('Plex Media Server')])
  assert.equal(await page.evaluate(() => window.requests.length), 5)
})

test('desktop view controls mount only the selected map, dependency or list view', async t => {
  const page = await openMap(t)
  const list = page.locator('.mobile-service-list')
  const canvas = page.locator('.map-canvas-scroll')
  await page.getByRole('button', { name: 'List', exact: true }).click()
  assert.equal(await list.isVisible(), true)
  assert.equal(await canvas.count(), 0)
  await page.getByRole('button', { name: 'Live topology' }).click()
  assert.equal(await canvas.isVisible(), true)
  assert.equal(await list.count(), 0)
  await page.getByRole('button', { name: 'Dependency paths' }).click()
  assert.equal(await canvas.count(), 0)
  assert.equal(await list.count(), 0)
  await page.getByRole('region', { name: 'Service connections' }).waitFor()
  assert.equal(await page.evaluate(() => window.requests.length), 3, 'changing views does not issue relationship requests')
})

test('dependency paths preview link reasons and distinguish navigation from inspection', async t => {
  const page = await openMap(t, false, {
    graphFor: name => name === 'Seerr Main' ? {
      ...seerrGraph,
      edges: [...seerrGraph.edges, { source: 'Remote provider', target: 'Seerr Main', strength: 'hard_runtime' }],
    } : { nodes: [], edges: [] },
  })
  await page.getByRole('button', { name: 'Dependency paths' }).click()
  const graph = page.getByRole('region', { name: 'Service connections' })
  const plex = graph.getByRole('button', { name: /^Plex Media Server/ })
  const seerr = graph.getByRole('button', { name: /^Seerr Main/ })
  const remote = graph.getByRole('button', { name: /^Remote provider/ })
  const preview = graph.locator('.graph-preview')
  const selection = page.locator('.inspector-title h2')
  const providerLink = graph.locator('.path-hit[aria-label^="Remote provider"]')
  await providerLink.focus()
  assert.match(await preview.innerText(), /Runtime dependency[\s\S]*Remote provider[\s\S]*→[\s\S]*Seerr Main/)
  await providerLink.blur()
  await plex.hover()
  await preview.waitFor()
  assert.match(await preview.innerText(), /Seerr Main[\s\S]*→[\s\S]*Plex Media Server/)
  assert.match(await preview.innerText(), /optional/i)
  await page.mouse.move(0, 0)
  await plex.focus()
  assert.match(await preview.innerText(), /documented integration/i)
  await plex.press('Space')
  assert.equal(await selection.innerText(), 'Plex Media Server')
  assert.deepEqual(await page.evaluate(() => window.navigations), [])

  await seerr.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.navigations), [serviceRoute('Seerr Main')])
  await remote.click()
  assert.equal(await selection.innerText(), 'Remote provider')
  await remote.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.navigations), [serviceRoute('Seerr Main')])
  await page.getByRole('checkbox', { name: 'Inspect only' }).check()
  await seerr.click()
  assert.equal(await selection.innerText(), 'Seerr Main')
  assert.deepEqual(await page.evaluate(() => window.navigations), [serviceRoute('Seerr Main')])
  await page.getByRole('checkbox', { name: 'Inspect only' }).uncheck()
  await graph.getByRole('button', { name: /^Archive/ }).click()
  assert.deepEqual(await page.evaluate(() => window.navigations), [serviceRoute('Seerr Main'), serviceRoute('Archive')])
  assert.equal(await page.evaluate(() => window.requests.length), 3)
  assert.equal(await page.evaluate(() => window.startupRequests), 1)
})

const createInventory = count => Array.from({ length: count }, (_, index) => ({
  process_name: index === 0
    ? 'AServiceNameWithAnExtremelyLongUnbrokenIdentifierToExerciseOverflow'
    : `Service ${String(index).padStart(2, '0')} with a long display name`,
  config_key: `fixture_${['sonarr', 'radarr', 'lidarr', 'whisparr', 'riven', 'decypharr', 'jellyfin', 'audiobookshelf', 'prowlarr', 'bazarr', 'plex', 'tautulli'][index % 12]}`,
  enabled: index < Math.max(1, Math.round(count * 15 / 43)),
}))

test('minimal mode loads the desktop service inventory before requesting relationships', async t => {
  for (const count of [0, 1, 43, 80]) {
    const services = createInventory(count)
    const page = await openMap(t, false, { minimal: true, services, sidebarState: 'expanded' })
    const list = page.locator('.mobile-service-list')
    const toggle = page.getByLabel('Show disabled', { exact: true })
    assert.equal(await toggle.isChecked(), false)
    assert.equal(await list.locator('button').count(), services.filter(service => service.enabled).length)
    await toggle.check()
    await page.waitForFunction(expected => document.querySelectorAll('.mobile-service-list button').length === expected, count)
    assert.equal(await list.isVisible(), true, `${count} services should have a visible list on desktop`)
    assert.equal(await page.locator('.process-map-svg').count(), 0, 'minimal mode should not mount the relationship canvas')
    assert.equal(await page.evaluate(() => window.requests.length), 0, 'initial minimal mode must pause relationship requests')
    assert.equal(await page.locator('.map-heading-bridge').isVisible(), false, 'minimal mode hides the decorative bridge animation')
    if (count === 0) await page.getByText('No services are configured yet.').waitFor()
    if (count > 0) {
      assert.equal(await list.locator('button').count(), count)
      await list.locator('button').first().press('Enter')
      assert.deepEqual(await page.evaluate(() => window.navigations), [serviceRoute(services[0].process_name)])
      assert.equal(await list.locator('[aria-pressed=true]').count(), 1)
      assert.equal(await page.locator('.inspector-title h2').innerText(), services[0].process_name)
      assert.equal(await page.evaluate(() => window.requests.length), 0, 'selecting an item must not load relationships in minimal mode')
      if (count === 43 && process.env.DUMB_MAP_SCREENSHOT_DIR) {
        await mkdir(process.env.DUMB_MAP_SCREENSHOT_DIR, { recursive: true })
        await applyScreenshotStyles(page)
        await page.screenshot({ path: join(process.env.DUMB_MAP_SCREENSHOT_DIR, 'after-minimal-map.png'), fullPage: true, animations: 'disabled' })
      }
    }
  }
})

test('minimal mode can be toggled both ways without starting an automatic relationship sweep', async t => {
  const page = await openMap(t)
  const initialCalls = await page.evaluate(() => window.requests.length)
  const setMinimalPreference = enabled => page.evaluate(value => {
    const key = 'dumb.minimalMode'
    const oldValue = localStorage.getItem(key)
    const newValue = JSON.stringify(value)
    localStorage.setItem(key, newValue)
    window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue, storageArea: localStorage, url: location.href }))
  }, enabled)

  await setMinimalPreference(true)
  await page.locator('.mobile-service-list').waitFor({ state: 'visible' })
  assert.equal(await page.locator('.process-map-svg').count(), 0)
  assert.equal(await page.evaluate(() => window.requests.length), initialCalls, 'entering minimal mode must pause automatic relationship requests')

  await setMinimalPreference(false)
  await page.locator('.map-canvas-scroll').waitFor({ state: 'attached' })
  assert.equal(await page.locator('.mobile-service-list').count(), 0)
  assert.equal(await page.evaluate(() => window.requests.length), initialCalls, 'leaving minimal mode reuses the fresh graph cache')
})

test('entering minimal mode aborts relationship requests already in flight', async t => {
  const page = await openMap(t, false, { leaveRequestsPending: true })
  await page.waitForFunction(() => window.requests.length === 3)
  const setMinimalPreference = enabled => page.evaluate(value => {
    const key = 'dumb.minimalMode'
    const oldValue = localStorage.getItem(key)
    const newValue = JSON.stringify(value)
    localStorage.setItem(key, newValue)
    window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue, storageArea: localStorage, url: location.href }))
  }, enabled)

  await setMinimalPreference(true)
  await page.locator('.mobile-service-list').waitFor({ state: 'visible' })
  assert.deepEqual(await page.evaluate(() => window.requests.map(request => request.signal?.aborted)), [true, true, true])
  assert.equal(await page.evaluate(() => window.requests.length), 3, 'minimal mode must not replace canceled work with automatic requests')
  assert.equal(await page.locator('.process-map-svg').count(), 0)
})

test('responsive topology stays inside its measured panel and resize does not refetch relationships', async t => {
  const services = createInventory(43)
  services[0].process_name = 'Seerr Main'
  services[0].config_key = 'seerr'
  services[1].process_name = 'Plex Media Server'
  services[1].config_key = 'plex'
  const graphFor = name => name === 'Seerr Main'
    ? {
        nodes: [{ id: 'Seerr Main' }, { id: 'Plex Media Server' }],
        edges: [{ source: 'Seerr Main', target: 'Plex Media Server', strength: 'soft_linkage' }],
      }
    : { nodes: [], edges: [] }
  const page = await openMap(t, false, { services, graphFor, sidebarState: 'expanded' })
  assert.equal(await page.evaluate(() => window.requests.length), 15)
  assert.equal(await page.locator('.service-node').count(), 15)
  assert.equal(await page.locator('.summary-total .summary-number').textContent(), '15')
  assert.equal(await page.locator('.summary-attention .summary-number').textContent(), '0')
  await page.getByLabel('Show disabled', { exact: true }).check()
  for (let i = 0; i < services.length; i++) await respond(page, 15 + i, services[i].process_name, graphFor(services[i].process_name))
  assert.equal(await page.locator('.service-node').count(), 43)
  assert.equal(await page.locator('.dependency-edge').count(), 1)
  const initialCalls = await page.evaluate(() => window.requests.length)
  const initialPath = await page.locator('.dependency-edge').getAttribute('d')
  for (const [width, sidebarState] of [[320, 'collapsed'], [375, 'collapsed'], [768, 'expanded'], [1024, 'collapsed'], [1440, 'expanded'], [1920, 'collapsed']]) {
    await page.setViewportSize({ width, height: 900 })
    await page.locator('body').evaluate((body, state) => {
      body.classList.remove('sidebar-expanded', 'sidebar-collapsed')
      body.classList.add(`sidebar-${state}`)
    }, sidebarState)
    await page.waitForFunction(() => {
      const panel = document.querySelector('.map-panel')
      const canvas = document.querySelector('.map-canvas-scroll')
      const svg = document.querySelector('.process-map-svg')
      const expectedViewWidth = Math.max(320, Math.round(panel?.clientWidth - 32 || 0))
      return panel && canvas && svg && svg.clientWidth > 0
        && svg.viewBox.baseVal.width === expectedViewWidth
        && canvas.scrollWidth <= canvas.clientWidth + 2
    })
    const geometry = await page.evaluate(() => {
      const svg = document.querySelector('.process-map-svg')
      const canvas = document.querySelector('.map-canvas-scroll')
      const viewBox = svg.viewBox.baseVal
      const bounds = [...svg.querySelectorAll('.workflow-zone-shell, .service-node-shell')].map(shape => ({
        x: Number(shape.getAttribute('x')),
        y: Number(shape.getAttribute('y')),
        width: Number(shape.getAttribute('width')),
        height: Number(shape.getAttribute('height')),
      }))
      return {
        viewport: innerWidth,
        pageWidth: document.documentElement.scrollWidth,
        viewWidth: viewBox.width,
        viewHeight: viewBox.height,
        canvasClientWidth: canvas.clientWidth,
        canvasScrollWidth: canvas.scrollWidth,
        bounds,
        overflowingElements: [...document.querySelectorAll('body *')].map(element => {
          const rect = element.getBoundingClientRect()
          return { tag: element.tagName.toLowerCase(), className: typeof element.className === 'string' ? element.className : '', left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width) }
        }).filter(rect => rect.right > innerWidth + 1 || rect.left < -1).sort((a, b) => b.right - a.right).slice(0, 8),
      }
    })
    assert.ok(geometry.pageWidth <= geometry.viewport, `${width}px has no page-level horizontal overflow: ${JSON.stringify(geometry.overflowingElements)}`)
    assert.ok(geometry.canvasScrollWidth <= geometry.canvasClientWidth + 2, `${width}px topology fits the measured panel`)
    assert.ok(geometry.bounds.every(rect => rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= geometry.viewWidth && rect.y + rect.height <= geometry.viewHeight), `${width}px outer nodes and family bounds stay inside the SVG viewBox`)
    assert.equal(await page.evaluate(() => window.requests.length), initialCalls, `${width}px resize must not refetch links`)
  }
  assert.notEqual(await page.locator('.dependency-edge').getAttribute('d'), initialPath, 'edge endpoints are recalculated with node positions')
  await page.evaluate(() => { document.documentElement.style.zoom = '2' })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), '200% zoom must not create page-level horizontal overflow')
  assert.equal(await page.evaluate(() => window.requests.length), initialCalls)
  if (process.env.DUMB_MAP_SCREENSHOT_DIR) {
    await mkdir(process.env.DUMB_MAP_SCREENSHOT_DIR, { recursive: true })
    await page.evaluate(() => { document.documentElement.style.zoom = '1' })
    await page.setViewportSize({ width: 1920, height: 1080 })
    await page.waitForTimeout(100)
    await applyScreenshotStyles(page)
    await page.screenshot({ path: join(process.env.DUMB_MAP_SCREENSHOT_DIR, 'after-live-map-43-services.png'), fullPage: true, animations: 'disabled' })
  }
})

test('minimal map text wraps without leaking scoped declarations onto the app shell', async t => {
  for (const width of [320, 375, 768, 1024, 1440, 1920]) {
    const page = await openMap(t, false, { minimal: true, services: createInventory(43), theme: width % 2 ? 'light' : null })
    await page.setViewportSize({ width, height: 900 })
    const bounds = await page.evaluate(() => {
      const inspector = document.querySelector('.service-inspector').getBoundingClientRect()
      const copy = document.querySelector('.inspector-description').getBoundingClientRect()
      const footnote = document.querySelector('.inspector-footnote').getBoundingClientRect()
      const root = document.querySelector('.process-map-page')
      return {
        pageWidth: document.documentElement.scrollWidth,
        viewportWidth: innerWidth,
        inspectorRight: inspector.right,
        descriptionRight: copy.right,
        footnoteRight: footnote.right,
        descriptionWhiteSpace: getComputedStyle(document.querySelector('.inspector-description')).whiteSpace,
        serviceNameWhiteSpace: getComputedStyle(document.querySelector('.mobile-node-copy strong')).whiteSpace,
        mode: root.classList.contains('is-minimal'),
      }
    })
    assert.equal(bounds.mode, true)
    assert.ok(bounds.pageWidth <= bounds.viewportWidth, `${width}px viewport must not gain page-level horizontal overflow`)
    assert.ok(bounds.descriptionRight <= bounds.inspectorRight + 1, `${width}px inspector description should wrap inside its panel`)
    assert.ok(bounds.footnoteRight <= bounds.inspectorRight + 1, `${width}px inspector footnote should wrap inside its panel`)
    assert.equal(bounds.descriptionWhiteSpace, 'normal')
    assert.equal(bounds.serviceNameWhiteSpace, 'normal')
    await page.evaluate(() => { document.documentElement.style.zoom = '2' })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${width}px at 200% zoom must not overflow horizontally`)
  }
})

test('manual relationship loading works in minimal mode and focus does not resume automatic requests', async t => {
  const services = createInventory(43)
  const page = await openMap(t, false, { minimal: true, services })
  await page.getByLabel('Show disabled', { exact: true }).check()
  await page.getByRole('button', { name: 'Load real links' }).click()
  await page.waitForFunction(() => window.requests.length >= 4)
  for (let index = 0; index < services.length; index += 1) {
    await respond(page, index, services[index].process_name, { nodes: [], edges: [] })
  }
  await page.getByText(/^Links checked at /).waitFor()
  const loadedRequestCount = await page.evaluate(() => window.requests.length)
  const baseTime = await page.evaluate(() => Date.now())
  await page.evaluate(now => {
    Date.now = () => now + 6 * 60 * 1000
    window.dispatchEvent(new Event('focus'))
  }, baseTime)
  await page.waitForTimeout(100)
  assert.equal(await page.evaluate(() => window.requests.length), loadedRequestCount)
  assert.equal(await page.locator('.mobile-service-list').isVisible(), true)
})

test('Órbita displays every declared connection and preserves normal-map state', async t => {
  const names = ['DUMB API','DUMB Frontend','Plex','Jellyfin','Sonarr','Radarr','AIOStreams','Prowlarr','Seerr','Zilean','Rclone','Zurg','Lidarr','Bazarr','Whisparr','Readarr','Chaptarr','Riven','Decypharr','InfiniDysk','AltMount','Cli Debrid','Slio Server','Tautulli','Navidrome','Kavita','Audiobookshelf','Jackett','FlareSolverr','Maintainerr','Kometa','Profilarr','NeutArr','Cleanuparr','SABnzbd','qBittorrent','StremThru','TorBox','RealDebrid','Emby','Sonarr Anime','Radarr 4K','Prowlarr Secondary']
  const services = names.map((process_name,i)=>({process_name,config_key:i===0?'dumb':i===1?'dumb_frontend':process_name.toLowerCase().replace(/ /g,'_'),enabled:i<27}))
  const nodes = services.map(service => ({ id: service.process_name, process_name: service.process_name }))
  const edges=[]
  const seen=new Set()
  for(let i=0;edges.length<42;i++){
    const source=nodes[(i*7+3)%43].id,target=nodes[(i*11+9)%43].id,key=source+'\0'+target
    if(source===target||seen.has(key))continue
    seen.add(key);edges.push({source,target,strength:i%4===0?'hard_configured':'hard_runtime',signals:['fixture']})
  }
  edges.push({source:nodes[9].id,target:nodes[18].id,strength:'soft_linkage',signals:['documented']})
  const pairs=edges.length
  edges.push({...edges[0],signals:['duplicate reason']})
  const page = await openMap(t, false, { aggregateSupported: true, services, aggregateGraph: {nodes,edges} })
  const before = await page.evaluate(() => ({ requests:window.aggregateRequests.length, startup:window.startupRequests, normal:localStorage.getItem('dashboard.defaultMapView') }))
  const normalFilter = page.getByRole('searchbox', { name: 'Filter services' })
  await normalFilter.fill('Sonarr')
  await page.getByRole('button', {name:'Órbita',exact:true}).click()
  const orbit=page.getByTestId('orbita-view')
  await orbit.waitFor()
  assert.equal(await orbit.locator('[data-node-id]').count(),43)
  assert.equal(await orbit.locator('[data-edge-id]').count(),pairs)
  assert.equal(await orbit.getByTestId('orbita-motion').count(),0, 'reduced motion is respected')
  const spectrum=orbit.getByTestId('orbita-spectrum')
  const disabledSpectrum=spectrum.getByRole('button',{name:/Disabled.*16/})
  await disabledSpectrum.click()
  assert.equal(await disabledSpectrum.getAttribute('aria-pressed'),'true')
  assert.equal(await orbit.locator('[data-node-id]').count(),16)
  await disabledSpectrum.click()
  assert.equal(await orbit.locator('[data-node-id]').count(),43)
  await orbit.locator('[data-node-id="DUMB API"]').press('Enter')
  await orbit.getByRole('button',{name:'Pin service',exact:true}).click()
  await orbit.locator('[data-node-id="Plex"]').press('Enter')
  await orbit.getByRole('button',{name:'Pin service',exact:true}).click()
  const watchDeck=orbit.getByTestId('orbita-pinned')
  assert.equal(await watchDeck.locator('.orbita-pinned-card').count(),2)
  await watchDeck.getByRole('button',{name:/DUMB API.*Running/}).click()
  assert.equal(await orbit.locator('.orbita-inspector strong').innerText(),'DUMB API')
  await watchDeck.getByRole('button',{name:'Remove Plex from watch deck'}).click()
  assert.equal(await watchDeck.locator('.orbita-pinned-card').count(),1)
  await page.evaluate(()=>window.dispatchEvent(new Event('dumb:session-change')))
  assert.equal(await watchDeck.count(),0,'watch deck clears on session change')

  const graphPanel=orbit.locator('.orbita-graph')
  await orbit.getByRole('button',{name:'Zoom in'}).click()
  await orbit.getByRole('button',{name:'Zoom in'}).click()
  const overview=orbit.getByTestId('orbita-minimap').getByRole('region')
  await overview.waitFor()
  await overview.focus()
  await overview.press('ArrowRight')
  assert.ok(await graphPanel.evaluate(el=>el.scrollLeft>0),'overview keyboard moves actual viewport')
  await orbit.locator('[data-node-id="DUMB API"]').press('Enter')
  await orbit.getByRole('button',{name:'Centre selection'}).click()
  assert.match(await orbit.locator('.orbita-inspector strong').innerText(),/DUMB API/)
  await orbit.getByRole('button',{name:'Overview: on'}).click()
  assert.equal(await orbit.getByTestId('orbita-minimap').count(),0)
  await orbit.getByRole('button',{name:'Overview: off'}).click()
  await orbit.getByRole('button',{name:'Fit all'}).click()
  await page.waitForFunction(()=>{const el=document.querySelector('.orbita-graph');return el.scrollWidth<=el.clientWidth+3&&el.scrollHeight<=el.clientHeight+3})
  assert.equal(await orbit.locator('[data-edge-id]').count(),pairs)

  const diagnostic=orbit.getByTestId('orbita-diagnostics')
  await orbit.locator('[data-node-id="'+edges[0].source+'"]').press('Enter')
  await diagnostic.getByRole('combobox',{name:'Alternative route destination'}).selectOption(edges[0].target)
  assert.match(await diagnostic.innerText(),/bounded routes/)
  await diagnostic.getByRole('button',{name:'Highlight route'}).click()
  assert.ok(await orbit.locator('.diagnostic-edge').count()>0)
  assert.equal(await orbit.locator('[data-edge-id]').count(),pairs)
  await diagnostic.getByRole('button',{name:'Highlight route'}).click()
  await diagnostic.getByRole('button',{name:/reachable downstream/}).click()
  assert.ok(await orbit.locator('.diagnostic-node').count()>0)
  await diagnostic.getByRole('button',{name:/reachable downstream/}).click()
  assert.match(await diagnostic.innerText(),/not failure causation or traffic/)

  const legend=orbit.getByRole('button',{name:/running endpoint pairs/})
  await legend.click()
  assert.equal(await legend.getAttribute('aria-pressed'),'true')
  assert.ok(await orbit.locator('.edge-dimmed').count()>0)
  assert.equal(await orbit.locator('[data-edge-id]').count(),pairs,'legend emphasizes but does not hide connections')
  await legend.click()
  assert.equal(await orbit.locator('.edge-dimmed').count(),0)
  await orbit.locator('[data-node-id="DUMB API"]').focus()
  assert.match(await orbit.getByTestId('orbita-preview').innerText(),/DUMB API.*Running/s)
  await orbit.locator('[data-edge-id]').first().focus()
  assert.match(await orbit.getByTestId('orbita-preview').innerText(),/Declared relationship/i)
  await orbit.locator('[data-edge-id]').first().press('Escape')
  assert.equal(await orbit.getByTestId('orbita-preview').count(),0)

  assert.equal(await orbit.getByTestId('orbita-stellar-comets').count(),0)
  await page.emulateMedia({reducedMotion:'no-preference'})
  await orbit.getByTestId('orbita-motion').waitFor()
  const runningPairs=edges.slice(0,pairs).filter(e=>e.strength!=='soft_linkage'&&names.indexOf(e.source)<27&&names.indexOf(e.target)<27).length
  assert.ok(runningPairs>0 && runningPairs<pairs)
  assert.equal(await orbit.getByTestId('orbita-declared-motion').locator('.orbita-link-particle').count(),runningPairs)
  assert.equal(await orbit.locator('[data-state-mode="disabled"] .orbita-link-particle').count(),0)
  assert.equal(await orbit.locator('[data-observed="true"]').count(),27)
  assert.equal(await orbit.locator('[data-state-mode="running"]').count(),runningPairs)
  const runningLink=edges.find(e=>e.strength!=='soft_linkage'&&names.indexOf(e.source)<27&&names.indexOf(e.target)<27)
  await page.evaluate(name=>window.fixtureStatus.set(name,{status:'running',health_status:'degraded',observed:Date.now()}),runningLink.source)
  await orbit.locator('.orbita-observed-burst').first().waitFor()
  const recorder=orbit.getByTestId('orbita-flight-recorder')
  await recorder.getByRole('combobox',{name:'History severity'}).selectOption('warning')
  assert.match(await recorder.locator('.flight-events').innerText(),/running → degraded/)
  await recorder.locator('.flight-events button').first().click()
  assert.match(await orbit.locator('.orbita-inspector strong').innerText(),new RegExp(runningLink.source))
  await recorder.getByRole('combobox',{name:'History severity'}).selectOption('all')

  assert.ok(await orbit.locator('[data-state-mode="attention"]').count()>0)
  assert.ok(await orbit.getByTestId('orbita-declared-motion').locator('.orbita-link-particle').count()<runningPairs)
  await page.evaluate(name=>window.fixtureStatus.set(name,{status:'unknown',stale:true}),runningLink.source)
  await orbit.locator('[data-node-id="'+runningLink.source+'"][data-observed="false"]').waitFor()
  assert.ok(await orbit.locator('[data-state-mode="unobserved"]').count()>0)
  await page.evaluate(name=>window.fixtureStatus.set(name,{status:'running',observed:Date.now()}),runningLink.source)
  await orbit.locator('[data-node-id="'+runningLink.source+'"][data-observed="true"]').waitFor()
  assert.equal(await orbit.locator('.stellar-orbit-comet').count(),5)
  assert.equal(await orbit.getByTestId('orbita-stellar-comets').locator('animateMotion').count(),9)
  const stellar=orbit.locator('.stellar-orbit-comet').first()
  const stellarPosition=()=>stellar.evaluate(e=>{const m=e.getCTM();return [m.e,m.f]})
  const stellarStart=await stellarPosition()
  await orbit.locator('.orbita-graph').scrollIntoViewIfNeeded()
  await page.waitForFunction(start=>{const el=document.querySelector('.stellar-orbit-comet'); const m=el?.getCTM();return m&&Math.hypot(m.e-start[0],m.f-start[1])>.1},stellarStart)
  assert.notDeepEqual(await stellarPosition(), stellarStart, 'stellar orbit actually moves')
  const particle=orbit.locator('.orbita-flow-particle').first()
  const position=()=>particle.evaluate(e=>{const m=e.getCTM();return [m.e,m.f]})
  const startPosition=await position()
  await page.waitForFunction(start=>{const el=document.querySelector('.orbita-flow-particle');const m=el?.getCTM();return m&&Math.hypot(m.e-start[0],m.f-start[1])>.1},startPosition)
  assert.notDeepEqual(await position(), startPosition, 'decorative particle actually moves')
  const linkParticle=orbit.locator('.orbita-link-particle').first()
  const linkPosition=()=>linkParticle.evaluate(e=>{const m=e.getCTM();return [m.e,m.f]})
  const linkStart=await linkPosition()
  await page.waitForFunction(start=>{const el=document.querySelector('.orbita-link-particle');const m=el?.getCTM();return m&&Math.hypot(m.e-start[0],m.f-start[1])>.1},linkStart)
  assert.notDeepEqual(await linkPosition(), linkStart,'illustrative light travels along a declared link')
  await orbit.getByRole('button',{name:'Atmosphere: on'}).click()
  assert.equal(await orbit.getByTestId('orbita-motion').count(),0,'atmospheric motion can be disabled independently')
  assert.ok(await orbit.getByTestId('orbita-declared-motion').locator('.orbita-link-particle').count()>0)
  await orbit.getByRole('button',{name:'Atmosphere: off'}).click()
  await orbit.getByRole('button',{name:'Motion: on'}).click()
  assert.equal(await orbit.getByTestId('orbita-motion').count(),0,'motion toggle stops particles')
  assert.equal(await orbit.getByTestId('orbita-declared-motion').count(),0)
  assert.equal(await orbit.getByTestId('orbita-stellar-comets').count(),0)
  assert.equal(await orbit.locator('.stellar-orbit-comet').count(),0)
  await orbit.getByRole('button',{name:'Motion: off'}).click()
  await orbit.getByTestId('orbita-motion').waitFor()
  await page.emulateMedia({reducedMotion:'reduce'})
  await orbit.getByTestId('orbita-motion').waitFor({state:'detached'})
  assert.equal(await page.evaluate(()=>window.aggregateRequests.length),before.requests)
  assert.equal(await page.evaluate(()=>window.startupRequests),before.startup)
  assert.match(await orbit.getByTestId('orbita-coverage').innerText(),/44 returned records; 43 directed pairs; 1 folded/)
  await orbit.getByRole('checkbox',{name:'Hide disabled'}).check()
  assert.equal(await orbit.locator('[data-node-id]').count(),27)
  await orbit.getByRole('checkbox',{name:'Hide disabled'}).uncheck()
  await orbit.getByRole('combobox',{name:'Filter by state'}).selectOption('disabled')
  assert.equal(await orbit.locator('[data-node-id]').count(),16)
  await orbit.getByRole('combobox',{name:'Filter by state'}).selectOption('all')
  await orbit.getByRole('button',{name:'Expand map'}).click()
  assert.equal(await orbit.locator('.orbita-body--expanded').count(),1)
  const fullscreenSupported=await page.evaluate(()=>document.fullscreenEnabled)
  await orbit.getByRole('button',{name:'Cinema view'}).click()
  if(fullscreenSupported){
    await orbit.getByRole('button',{name:'Exit cinema'}).waitFor()
    await page.waitForFunction(()=>Boolean(document.fullscreenElement))
    await orbit.getByRole('button',{name:'Exit cinema'}).click()
    await page.waitForFunction(()=>!document.fullscreenElement)
    await orbit.getByRole('button',{name:'Cinema view'}).waitFor()
    assert.equal(await orbit.getByRole('button',{name:'Cinema view'}).getAttribute('aria-pressed'),'false')
  }else{
    assert.equal(await orbit.locator('.orbita-body--expanded').count(),1)
  }
  assert.equal(await orbit.locator('[data-edge-id]').count(),pairs)

  await orbit.getByRole('button',{name:'Compact view'}).click()
  await orbit.locator('[data-node-id]').first().press('Enter')
  assert.match(await orbit.locator('.orbita-inspector').innerText(),/Upstream services/)
  await orbit.locator('[data-edge-id]').last().press('Enter')
  assert.match(await orbit.locator('.orbita-inspector').innerText(),/documented|optional/i)
  assert.equal(await orbit.locator('[data-edge-id]').count(),pairs, 'selection must not silently filter connections')
  const selectedDetails=await orbit.locator('.orbita-inspector strong').innerText()
  await orbit.getByRole('combobox',{name:'Orbital composition'}).selectOption('horizon')
  assert.equal(await orbit.locator('[data-node-id]').count(),43)
  assert.equal(await orbit.locator('[data-edge-id]').count(),pairs)
  assert.equal(await orbit.getByTestId('orbita-horizon-field').count(),1)
  await orbit.locator('canvas[data-decoration="ambient-only"]').waitFor()
  const atmosphere=orbit.locator('canvas[data-decoration="ambient-only"]')
  await page.waitForFunction(()=>{const c=document.querySelector('canvas[data-decoration="ambient-only"]');return c?.width>300&&c?.height>150})
  assert.equal(await atmosphere.evaluate(el=>getComputedStyle(el).pointerEvents),'none')
  assert.equal(await atmosphere.evaluate(el=>getComputedStyle(el).position),'absolute')
  await page.emulateMedia({reducedMotion:'no-preference'})
  const canvasSample=()=>atmosphere.evaluate(c=>{const ctx=c.getContext('2d');const x=Math.max(0,Math.floor(c.width/2)-32),y=Math.max(0,Math.floor(c.height/2)-32);return Array.from(ctx.getImageData(x,y,64,64).data).reduce((a,v,i)=>(a+v*(i%13+1))%2147483647,0)})
  const sample=await canvasSample()
  await page.waitForFunction(first=>{const c=document.querySelector('canvas[data-decoration="ambient-only"]'),ctx=c?.getContext('2d');if(!ctx)return false;const x=Math.max(0,Math.floor(c.width/2)-32),y=Math.max(0,Math.floor(c.height/2)-32);return Array.from(ctx.getImageData(x,y,64,64).data).reduce((a,v,i)=>(a+v*(i%13+1))%2147483647,0)!==first},sample)
  await orbit.getByRole('button',{name:'Atmosphere: on'}).click()
  assert.equal(await atmosphere.count(),0)
  assert.equal(await orbit.locator('[data-edge-id]').count(),pairs)
  await orbit.getByRole('button',{name:'Atmosphere: off'}).click()
  await page.emulateMedia({reducedMotion:'reduce'})

  assert.equal(await orbit.locator('.orbita-inspector strong').innerText(),selectedDetails)
  await orbit.getByRole('combobox',{name:'Orbital composition'}).selectOption('galaxy')
  assert.equal(await orbit.locator('[data-node-id]').count(),43)
  assert.equal(await orbit.locator('[data-edge-id]').count(),pairs)
  assert.equal(await orbit.getByTestId('orbita-galaxy-field').count(),1)
  assert.equal(await orbit.locator('.orbita-inspector strong').innerText(),selectedDetails)
  await orbit.getByRole('combobox',{name:'Orbital composition'}).selectOption('constellation')
  assert.equal(await orbit.locator('[data-node-id]').count(),43)
  assert.equal(await orbit.locator('[data-edge-id]').count(),pairs)
  assert.ok(await orbit.getByTestId('orbita-constellation-planes').locator('polygon').count()>0)
  assert.equal(await orbit.locator('.orbita-inspector strong').innerText(),selectedDetails)
  await orbit.getByRole('combobox',{name:'Orbital composition'}).selectOption('fibres')
  assert.equal(await orbit.locator('[data-edge-id]').count(),pairs)
  assert.equal(await orbit.locator('.orbita-inspector strong').innerText(),selectedDetails)

  if (process.env.DUMB_MAP_SCREENSHOT_DIR) {
    await mkdir(process.env.DUMB_MAP_SCREENSHOT_DIR,{recursive:true})
    await orbit.screenshot({path:join(process.env.DUMB_MAP_SCREENSHOT_DIR,'orbita-43-desktop.png'),animations:'disabled'})
  }
  await page.getByRole('button',{name:'Live topology',exact:true}).click()
  assert.equal(await normalFilter.inputValue(),'Sonarr')
  assert.equal(await page.evaluate(()=>window.aggregateRequests.length),before.requests)
  assert.equal(await page.evaluate(()=>window.startupRequests),before.startup)
  await page.setViewportSize({width:430,height:900})
  await page.getByRole('button',{name:'Órbita',exact:true}).click()
  await orbit.waitFor()
  assert.equal(await orbit.locator('[data-node-id]').count(),43)
  assert.equal(await orbit.locator('[data-edge-id]').count(),pairs)
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  if (process.env.DUMB_MAP_SCREENSHOT_DIR) await orbit.screenshot({path:join(process.env.DUMB_MAP_SCREENSHOT_DIR,'orbita-43-mobile.png'),animations:'disabled'})
})
