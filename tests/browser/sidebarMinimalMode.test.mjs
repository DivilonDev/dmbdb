import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import { chromium, firefox } from 'playwright'
import { compileStyle, parse } from 'vue/compiler-sfc'
import { readFile } from 'node:fs/promises'
import { buildVueComponentHarness } from '../support/vueComponentHarness.mjs'

const source = await readFile(new URL('../../components/SideBar.vue', import.meta.url), 'utf8')
const componentFile = new URL('../../components/SideBar.vue', import.meta.url).pathname
const componentScope = 'sidebar-minimal-fixture'
const descriptor = parse(source, { filename: componentFile }).descriptor
const compiledStyles = compileStyle({
  source: descriptor.styles.map(style => style.content).join('\n'),
  filename: componentFile,
  id: componentScope,
  scoped: true,
})
if (compiledStyles.errors.length) throw compiledStyles.errors[0]

let server
let origin
let bundle

before(async () => {
  bundle = await buildVueComponentHarness(`
    import { createApp, h, ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
    import SideBar from '~/components/SideBar.vue'
    Object.assign(globalThis, { ref, computed, watch, onMounted, onUnmounted, nextTick })
    const states = new Map()
    globalThis.useState = (key, initial) => {
      if (!states.has(key)) states.set(key, ref(initial()))
      return states.get(key)
    }
    globalThis.useRouter = () => ({ currentRoute: ref({ name: 'index' }), push: async () => {} })
    globalThis.useProcessesStore = () => ({
      projectName: 'DUMB', processesLoaded: true, processes: [], getProcessesList: [], enabledProcesses: [],
    })
    const app = createApp(SideBar)
    app.component('NuxtLink', {
      props: ['to'],
      setup(props, { attrs, slots }) {
        return () => h('a', { ...attrs, href: '#' }, slots.default?.())
      },
    })
    app.mount('#app')
    window.setUpdateRows = rows => { states.get('dashboardUpdateRows').value = rows }
    window.__sidebarReady = true
    addEventListener('pagehide', () => app.unmount(), { once: true })
  `, { modules: {
    '~/stores/auth.js': `export const useAuthStore = () => window.testSecuritySession || ({ user: null, isAuthenticated: false })`,
    '~/stores/status.js': `export const useStatusStore = () => ({ statusByName: new Map(), statusForService: () => ({}) })`,
    '~/stores/ui.js': `export const useUiStore = () => ({ sidebarPreferences: {}, async getSidebarPreferences() { return {} }, async saveSidebarPreferences() {} })`,
    '~/helper/serviceOrder.js': `export const orderServicesByPreference = services => services`,
    '~/helper/serviceBrands.js': `export const serviceBrandUrl = () => ''; export const serviceSymbol = () => 'deployed_code'; export const serviceSymbolColor = () => 'blue'`,
    '~/helper/cliDebridIdentity.js': `export const serviceDisplayName = service => service?.process_name || service?.name || ''`,
    '~/composables/useDashboardPreferences.js': `import { ref } from 'vue'; export const useDashboardPreferences = () => ({ showMap: ref(false) })`,
    '~/services/useService.js': `export default () => ({ processService: { async getCapabilities() {
      if (typeof window.testSecurityReads !== 'number') return {}
      window.testSecurityReads++
      return { security_monitoring: true, security_monitoring_protocol: 1 }
    } } })`,
  } })

  server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://fixture.invalid').pathname
    if (pathname === '/fixture.js') {
      response.setHeader('content-type', 'text/javascript')
      response.end(bundle)
      return
    }
    response.setHeader('content-type', 'text/html')
    response.end('<!doctype html><html><head><style>*{box-sizing:border-box}html,body,#app{height:100%;margin:0}#app{width:min(360px,100vw);height:100vh}.app-sidebar{display:flex;width:100%;height:100%;min-width:0;flex-direction:column;overflow:auto}.sidebar-scroll-content{flex:1 0 auto}</style></head><body><div id="app"></div></body></html>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
})

for (const engine of [chromium, firefox]) {
  test(engine.name() + ': sidebar counts held majors and eligible patches once per service', { timeout: 30000 }, async t => {
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage()
    await page.goto(origin)
    await page.addScriptTag({ content: bundle, type: 'module' })
    await page.waitForFunction(() => window.__sidebarReady)
    const held = {
      status: 'blocked', reason: 'major_update_requires_selection', major_update_available: true,
      major_update_version: 'v3.0.1', current_version: '2.39.0', available_version: '2.39.0',
    }
    await page.evaluate(offer => window.setUpdateRows([{ process_name: 'Audiobookshelf', update_status: offer }]), held)
    await page.getByRole('button', { name: 'Service updates, 1 available' }).waitFor()
    await page.evaluate(offer => window.setUpdateRows([
      { process_name: 'Audiobookshelf', update_status: { ...offer, status: 'update_available', reason: null, current_version: '2.38.0' } },
      { process_name: 'Example', update_status: { status: 'update_available', available_version: '1.2.3' } },
    ]), held)
    await page.getByRole('button', { name: 'Service updates, 2 available' }).waitFor()
    assert.equal(await page.locator('.sidebar-updates-count').innerText(), '2')
  })
}

test('minimal sidebar keeps navigation keyboard operable and leaves the preference in Settings', { timeout: 90000 }, async t => {
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 360, height: 800 }, reducedMotion: 'reduce', hasTouch: true, isMobile: true })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text()) })

  await page.addInitScript(() => {
    localStorage.setItem('dumb.minimalMode', 'true')
    globalThis.process = { client: true }
  })
  await page.goto(origin)
  await page.addScriptTag({ content: bundle, type: 'module' })
  await page.waitForFunction(() => window.__sidebarReady && document.querySelector('.service-scroll'))
  await page.addStyleTag({ content: compiledStyles.code })
  await page.evaluate(scope => {
    document.querySelectorAll('.app-sidebar, .app-sidebar *').forEach(element => element.setAttribute(`data-v-${scope}`, ''))
  }, componentScope)

  assert.equal(await page.locator('.sidebar-bottom-menu, .sidebar-tools-panel, .sidebar-service-search').count(), 0)
  const workspace = page.getByRole('button', { name: 'Workspace' })
  await workspace.press('Space')
  assert.equal(await workspace.getAttribute('aria-expanded'), 'false')
  assert.equal(await page.locator('.sidebar-primary-nav').count(), 0)
  await workspace.press('Enter')
  assert.equal(await workspace.getAttribute('aria-expanded'), 'true')
  assert.equal(await page.evaluate(() => localStorage.getItem('dumb.minimalMode')), 'true')
  assert.deepEqual(pageErrors, [])
})

test('minimal mode keeps Security discoverable after a renewed session', async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  await page.goto(origin)
  await page.evaluate(() => {
    localStorage.setItem('dumb.minimalMode', 'true')
    sessionStorage.setItem('dumb_access_token', 'first')
    window.testSecurityReads = 0
    window.testSecuritySession = { isAuthEnabled: true, isAuthenticated: true, user: { username: 'fixture' } }
  })
  await page.addScriptTag({ content: bundle, type: 'module' })
  const link = page.getByRole('link', { name: 'Security', exact: true })
  await link.waitFor()
  await page.evaluate(() => {
    sessionStorage.setItem('dumb_access_token', 'second')
    window.dispatchEvent(new Event('dumb:session-change'))
  })
  await page.waitForFunction(() => window.testSecurityReads === 2)
  await link.waitFor()
  assert.equal(await page.locator('.sidebar-tools-panel').count(), 0)
})
